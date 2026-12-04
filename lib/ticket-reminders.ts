/**
 * Morning "still open" reminders for tickets (Dec 4 2026).
 *
 * Every morning (Inngest `nexus-ticket-reminders`, 7:00 ET daily) each person gets ONE
 * email listing their open tickets that are at least a day old, oldest first:
 *   • open work orders — not finished (WO_DONE) and NOT on hold / waiting on parts
 *     ("stuck" jobs are skipped on purpose), sent to whoever is assigned:
 *     assigned_to → their Nexus profile email, else assignee_id → the technician's email
 *   • open service requests (new / acknowledged — not yet a job, not closed)
 *   Anything with no one assigned (and every open request) goes to info@gateguard.co.
 * Resend batch with a per-day idempotency key, so a retry never sends twice.
 */
import { createClient } from '@supabase/supabase-js'
import { sendEmailBatch, type BatchEmail } from '@/lib/email-sender'

const sb = () => createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!)
const APP_URL = () => (process.env.NEXT_PUBLIC_APP_URL || 'https://portal.gateguard.co').replace(/\/+$/, '')
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>

export const OFFICE_EMAIL = 'info@gateguard.co'
export const MIN_AGE_HOURS = 24
/** Finished jobs — never reminded. */
export const DONE = ['completed', 'complete', 'closed', 'done', 'cancelled', 'canceled', 'invoiced']
/** "Stuck" on purpose — on hold / waiting on parts — skipped. */
export const PAUSED = ['on_hold', 'hold', 'waiting_parts', 'parts_ordered', 'pending_parts', 'waiting', 'blocked']
const OPEN_REQUEST = ['new', 'acknowledged']

export type Ticket = { kind: 'job' | 'request'; id: string; title: string; site: string | null; status: string; created_at: string; days: number; link: string; number?: string | null }
const validEmail = (e: unknown) => typeof e === 'string' && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e.trim())
const esc = (s: string) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string))
const nice = (s: string) => s.replace(/_/g, ' ')
export const isRemindable = (status: unknown) => { const s = String(status ?? '').toLowerCase(); return !DONE.includes(s) && !PAUSED.includes(s) }

async function readAll(q: () => Row, page = 1000, max = 5000): Promise<{ rows: Row[]; error?: string }> {
  const rows: Row[] = []
  for (let from = 0; from < max; from += page) {
    const { data, error } = await q().range(from, from + page - 1)
    if (error) return { rows, error: error.message }
    rows.push(...(data ?? []))
    if ((data ?? []).length < page) break
  }
  return { rows }
}

/** Who gets which tickets: email → { name, tickets }. Pure enough to test with a fake database. */
export async function buildReminders(now = new Date()): Promise<{ byEmail: Map<string, { name: string | null; tickets: Ticket[] }>; errors: string[]; counts: { jobs: number; requests: number; skipped_paused: number } }> {
  const db = sb()
  const errors: string[] = []
  const cutoff = new Date(now.getTime() - MIN_AGE_HOURS * 3600e3).toISOString()
  const day = (iso: string) => Math.max(1, Math.floor((now.getTime() - Date.parse(iso)) / 864e5))

  const jobsR = await readAll(() => db.from('work_orders').select('id, wo_number, title, status, site_id, customer_name, created_at, assigned_to, assignee_id, assignee_name').lte('created_at', cutoff).order('created_at', { ascending: true }))
  if (jobsR.error) errors.push(`jobs: ${jobsR.error}`)
  let skippedPaused = 0
  const jobs = jobsR.rows.filter(j => {
    const s = String(j.status ?? '').toLowerCase()
    if (DONE.includes(s)) return false
    if (PAUSED.includes(s)) { skippedPaused++; return false }
    return true
  })
  const reqR = await readAll(() => db.from('wo_requests').select('id, title, status, site_id, created_at').in('status', OPEN_REQUEST).lte('created_at', cutoff).order('created_at', { ascending: true }))
  if (reqR.error) errors.push(`requests: ${reqR.error}`)
  const requests = reqR.rows

  // Names for the property column.
  const siteIds = [...new Set([...jobs, ...requests].map(x => x.site_id).filter(Boolean))]
  const siteName = new Map<string, string>()
  for (let i = 0; i < siteIds.length; i += 200) {
    const { data, error } = await db.from('sites').select('id, name').in('id', siteIds.slice(i, i + 200))
    if (error) { errors.push(`sites: ${error.message}`); break }
    for (const s of data ?? []) siteName.set(s.id, s.name)
  }
  // Assigned people: Nexus profile first, then the technician record.
  const profIds = [...new Set(jobs.map(j => j.assigned_to).filter(Boolean))]
  const techIds = [...new Set(jobs.filter(j => !j.assigned_to && j.assignee_id).map(j => j.assignee_id))]
  const prof = new Map<string, Row>(), tech = new Map<string, Row>()
  for (let i = 0; i < profIds.length; i += 200) {
    const { data, error } = await db.from('profiles').select('id, email, first_name, last_name').in('id', profIds.slice(i, i + 200))
    if (error) { errors.push(`profiles: ${error.message}`); break }
    for (const p of data ?? []) prof.set(p.id, p)
  }
  for (let i = 0; i < techIds.length; i += 200) {
    const { data, error } = await db.from('technicians').select('id, email, name').in('id', techIds.slice(i, i + 200))
    if (error) { errors.push(`technicians: ${error.message}`); break }
    for (const t of data ?? []) tech.set(t.id, t)
  }

  const byEmail = new Map<string, { name: string | null; tickets: Ticket[] }>()
  const put = (email: string, name: string | null, t: Ticket) => {
    const k = email.trim().toLowerCase()
    const cur = byEmail.get(k) ?? { name, tickets: [] }
    cur.tickets.push(t); byEmail.set(k, cur)
  }
  for (const j of jobs) {
    const t: Ticket = { kind: 'job', id: j.id, number: j.wo_number ?? null, title: String(j.title || 'Job'), site: siteName.get(j.site_id) ?? j.customer_name ?? null, status: nice(String(j.status || 'open')), created_at: j.created_at, days: day(j.created_at), link: `${APP_URL()}/?tab=jobs&job=${j.id}` }
    const p = j.assigned_to ? prof.get(j.assigned_to) : null
    const tc = !p && j.assignee_id ? tech.get(j.assignee_id) : null
    if (p && validEmail(p.email)) put(p.email, [p.first_name, p.last_name].filter(Boolean).join(' ') || null, t)
    else if (tc && validEmail(tc.email)) put(tc.email, tc.name ?? j.assignee_name ?? null, t)
    else put(OFFICE_EMAIL, null, { ...t, title: `${t.title}${j.assignee_name ? ` (assigned to ${j.assignee_name} — no email on file)` : ' (no one assigned)'}` })
  }
  for (const r of requests) put(OFFICE_EMAIL, null, { kind: 'request', id: r.id, title: String(r.title || 'Service request'), site: siteName.get(r.site_id) ?? null, status: r.status === 'new' ? 'new request' : 'request seen, not a job yet', created_at: r.created_at, days: day(r.created_at), link: `${APP_URL()}/?tab=jobs` })
  for (const v of byEmail.values()) v.tickets.sort((a, b) => a.created_at.localeCompare(b.created_at))
  return { byEmail, errors, counts: { jobs: jobs.length, requests: requests.length, skipped_paused: skippedPaused } }
}

export function reminderEmail(to: string, name: string | null, tickets: Ticket[]): BatchEmail {
  const office = to === OFFICE_EMAIL
  const n = tickets.length
  const subject = office ? `${n} open ticket${n === 1 ? '' : 's'} with no one assigned` : `${n} open ticket${n === 1 ? '' : 's'} still need${n === 1 ? 's' : ''} you`
  const rows = tickets.map(t => `<tr>
    <td style="padding:8px 10px;border-top:1px solid #E5E5EA;vertical-align:top"><a href="${esc(t.link)}" style="color:#0071E3;text-decoration:none;font-weight:600">${esc(t.title)}</a>${t.number ? `<div style="font-size:12px;color:#6E6E73">#${esc(String(t.number))}</div>` : ''}</td>
    <td style="padding:8px 10px;border-top:1px solid #E5E5EA;vertical-align:top;color:#3A3A3C">${esc(t.site ?? '—')}</td>
    <td style="padding:8px 10px;border-top:1px solid #E5E5EA;vertical-align:top;color:#3A3A3C;white-space:nowrap">${esc(t.status)}</td>
    <td style="padding:8px 10px;border-top:1px solid #E5E5EA;vertical-align:top;white-space:nowrap;font-weight:600;color:${t.days >= 7 ? '#D70015' : t.days >= 3 ? '#B25000' : '#1D1D1F'}">${t.days} day${t.days === 1 ? '' : 's'}</td>
  </tr>`).join('')
  const hello = office ? 'These tickets are still open and no one with an email is assigned:' : `${name ? `Hi ${esc(name.split(' ')[0])}, these` : 'These'} tickets are still open and assigned to you. Please update or finish them today — or set them On hold / Waiting on parts if they’re stuck, and they’ll stop showing here.`
  const html = `<div style="font-family:-apple-system,Segoe UI,Arial,sans-serif;font-size:14px;color:#1D1D1F;line-height:1.45">
    <p style="margin:0 0 12px">${hello}</p>
    <table style="border-collapse:collapse;width:100%;max-width:720px;font-size:13px">
      <tr><th align="left" style="padding:6px 10px;color:#6E6E73;font-weight:600">Ticket</th><th align="left" style="padding:6px 10px;color:#6E6E73;font-weight:600">Property</th><th align="left" style="padding:6px 10px;color:#6E6E73;font-weight:600">Status</th><th align="left" style="padding:6px 10px;color:#6E6E73;font-weight:600">Open</th></tr>
      ${rows}
    </table>
    <p style="margin:16px 0 0;font-size:12px;color:#6E6E73">Sent every morning for open tickets a day old or more · Gate Guard Nexus</p></div>`
  return { to, subject, html }
}

/** Build and send today's reminders. */
export async function sendTicketReminders(now = new Date()) {
  const { byEmail, errors, counts } = await buildReminders(now)
  const emails = [...byEmail.entries()].map(([to, v]) => reminderEmail(to, v.name, v.tickets))
  const day = now.toLocaleDateString('en-CA', { timeZone: 'America/New_York' })
  let sent = 0
  for (let i = 0; i < emails.length; i += 100) {
    const r = await sendEmailBatch(emails.slice(i, i + 100), `ticket-reminders-${day}-${i}`)
    sent += r.sent.length
    for (const f of r.failed) errors.push(`email to ${emails[i + f.index]?.to}: ${f.error}`)
  }
  return { people: emails.length, sent, ...counts, errors }
}
