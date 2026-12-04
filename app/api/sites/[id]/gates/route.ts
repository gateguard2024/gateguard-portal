/**
 * /api/sites/[id]/gates — Gate Watch (AI that alerts when a gate is left open).
 *
 * GET                       → { gates } for the property (live state, no pictures except the last close-up)
 * GET ?gate=<id>            → { gate, refs, checks } — taught pictures + recent checks (setup screen)
 * POST { action, … }
 *   snapshot   { camera_key }                    → { image, stale } current full frame (to draw the outline)
 *   save       { id?, camera_key, camera_name, label, gate_type, region, threshold_min,
 *                brivo_door_id, hold_open_hours, notify_phones, notify_emails, notes, enabled }   → { gate }
 *   delete     { id }
 *   teach      { id, state: open|closed }        → saves the gate's CURRENT picture as an example
 *   delete_ref { ref_id }
 *   test       { id }                            → { verdict, … } a dry run — nothing changes
 *   check_now  { id }                            → runs a real check (may raise / clear an alert)
 *   feedback   { id, correct: open|closed, teach_only? } → "that was wrong": saves the last close-up as an
 *                                                  example of the right state and fixes the gate's state
 *   confirm    { id }                            → "that was right": saves the last close-up as a confirmed
 *                                                  example of the current state
 *   test_alert { id }                            → sends a real [Test] email to info@ + this gate's emails (setup rights)
 * Every Right / Wrong is logged (site_events 'gate_ai_feedback', once per reading) → accuracy on the list.
 * Seeing gates and giving feedback = the 'cameras' permission. Setting gates up = Gate Guard
 * corporate or the dealer's admin (and cameras permission).
 */
import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import sharp from 'sharp'
import { getCurrentUser } from '@/lib/current-user'
import { canOperate } from '@/lib/system-access'
import { normalizeRole } from '@/lib/permissions'
import { cropGate, signature, judgeGate } from '@/lib/gate-ai'
import { alertContacts, bookGateChecks, checkAndApply, sendContactTest, gateInfo, gateUptime, grabFrame, loadRefs, recordDowntime, sendGateTestEmail, CLOSED_SEC } from '@/lib/gate-watch'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'
export const maxDuration = 60

const db = () => createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!)
const LIVE_COLS = 'id, site_id, camera_key, camera_name, label, gate_type, region, threshold_sec, enabled, brivo_door_id, hold_open_hours, notify_phones, notes, state, state_since, open_since, pending_state, pending_count, unclear_count, last_checked_at, last_verdict, last_confidence, last_method, last_reason, last_frame, incident_id, alerted_at, updated_at, created_at'
const TYPES = ['swing', 'slide', 'barrier_arm', 'vertical_lift', 'other']
const bad = (m: string, s = 400) => NextResponse.json({ error: m }, { status: s })

async function access(siteId: string) {
  const user = await getCurrentUser()
  const view = await canOperate(user, siteId, 'cameras')
  const setup = view && (user.isCorporate || normalizeRole(user.role) === 'admin')
  // Who gets alerts: only Gate Guard admins change it (Dec 2026 decision).
  const alertAdmin = view && user.isCorporate && normalizeRole(user.role) === 'admin'
  return { user, view, setup, alertAdmin }
}

async function getGate(siteId: string, id: unknown) {
  if (typeof id !== 'string' || !id) return null
  const { data } = await db().from('gate_watches').select('*').eq('id', id).eq('site_id', siteId).maybeSingle()
  return data
}

export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const a = await access(params.id)
  if (!a.view) return bad('No camera access at this property.', 403)
  const gateId = req.nextUrl.searchParams.get('gate')
  if (gateId) {
    const g = await getGate(params.id, gateId)
    if (!g) return bad('Gate not found.', 404)
    const [refs, checks] = await Promise.all([
      db().from('gate_watch_refs').select('id, state, image, source, created_by, created_at').eq('gate_id', g.id).order('created_at', { ascending: false }).limit(24),
      db().from('gate_watch_checks').select('checked_at, method, verdict, confidence, vehicle, reason, ms, state_after').eq('gate_id', g.id).order('checked_at', { ascending: false }).limit(40),
    ])
    if (refs.error) return bad(refs.error.message, 500)
    return NextResponse.json({ gate: g, refs: refs.data ?? [], checks: checks.data ?? [], can_setup: a.setup })
  }
  // notify_emails needs migration 214 — until it's run, list the gates without it.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let { data, error }: { data: any[] | null; error: { message: string } | null } = await db().from('gate_watches').select(`${LIVE_COLS}, notify_emails`).eq('site_id', params.id).order('label')
  if (error && /notify_emails/.test(error.message)) ({ data, error } = await db().from('gate_watches').select(LIVE_COLS).eq('site_id', params.id).order('label'))
  if (error) return bad(/does not exist/i.test(error.message) ? 'Gate Watch needs migration 210.' : error.message, 500)
  const ids = (data ?? []).map(g => g.id)
  const counts: Record<string, { open: number; closed: number }> = {}
  if (ids.length) {
    const { data: r } = await db().from('gate_watch_refs').select('gate_id, state').in('gate_id', ids)
    for (const x of r ?? []) { counts[x.gate_id] ??= { open: 0, closed: 0 }; counts[x.gate_id][x.state as 'open' | 'closed']++ }
  }
  // Right / wrong answers people gave in the last 30 days → accuracy, and whether the latest reading is marked.
  const fb: Record<string, { right: number; wrong: number; rated: string[] }> = {}
  if (ids.length) {
    const { data: ev } = await db().from('site_events').select('metadata').eq('site_id', params.id).eq('event_type', 'gate_ai_feedback').gte('created_at', new Date(Date.now() - 30 * 864e5).toISOString()).limit(2000)
    for (const e of ev ?? []) {
      const m = (e.metadata ?? {}) as Record<string, unknown>
      const id = String(m.gate_id ?? ''); if (!id) continue
      fb[id] ??= { right: 0, wrong: 0, rated: [] }
      if (m.right === true) fb[id].right++; else if (m.right === false) fb[id].wrong++
      if (m.checked_at) fb[id].rated.push(String(m.checked_at))
    }
  }
  // Up / down over 30 days (gate_downtime, 216). Gates = the ones Gate Watch is turned on for.
  const up = await gateUptime((data ?? []) as Record<string, unknown>[], 30)
  const list = (data ?? []).map(g => ({ ...g, taught: counts[g.id] ?? { open: 0, closed: 0 }, uptime: up.byGate[g.id] ?? null, feedback: { right: fb[g.id]?.right ?? 0, wrong: fb[g.id]?.wrong ?? 0, rated: !!g.last_checked_at && (fb[g.id]?.rated ?? []).includes(String(g.last_checked_at)) } }))
  const on = list.filter(g => g.enabled)
  const pcts = on.map(g => g.uptime?.up_pct).filter((x): x is number => typeof x === 'number')
  const downs = on.map(g => g.uptime?.avg_down_ms).filter((x): x is number => typeof x === 'number')
  const summary = {
    watched: on.length,
    down: on.filter(g => g.state === 'left_open').length,
    blind: on.filter(g => g.state === 'blind').length,
    up_pct: pcts.length ? Math.round((pcts.reduce((a, b) => a + b, 0) / pcts.length) * 10) / 10 : null,
    down_count: on.reduce((a, g) => a + (g.uptime?.down_count ?? 0), 0),
    avg_down_ms: downs.length ? Math.round(downs.reduce((a, b) => a + b, 0) / downs.length) : null,
    days: 30, uptime_error: up.error ?? null,
  }
  // Who gets alerts (migration 252) — shown to people who can set up gates; edited by Gate Guard admins.
  const contacts = a.setup ? await alertContacts(params.id) : null
  return NextResponse.json({
    gates: list, summary, can_setup: a.setup,
    alerts: contacts ? { ready: contacts.ok, error: contacts.error ?? null, always: 'info@gateguard.co', contacts: contacts.rows, can_edit: a.alertAdmin } : null,
  })
}

/** Was this reading already marked right/wrong? (one answer per reading) */
async function alreadyRated(siteId: string, g: Record<string, unknown>): Promise<boolean> {
  if (!g.last_checked_at) return false
  const { data } = await db().from('site_events').select('id').eq('site_id', siteId).eq('event_type', 'gate_ai_feedback').eq('metadata->>gate_id', String(g.id)).eq('metadata->>checked_at', String(g.last_checked_at)).limit(1)
  return !!data?.length
}
async function logFeedback(siteId: string, g: Record<string, unknown>, right: boolean, who: string): Promise<string | null> {
  const title = `Gate AI ${right ? 'right' : 'wrong'} — ${g.label}`
  const { error } = await db().from('site_events').insert({
    site_id: siteId, event_type: 'gate_ai_feedback', event_source: 'gate_ai', title, summary: title, severity: 'info',
    description: `${who} marked the reading (${g.last_verdict ?? g.state}) as ${right ? 'right' : 'wrong'}.`,
    metadata: { gate_id: g.id, right, checked_at: g.last_checked_at ?? null, verdict: g.last_verdict ?? null, state: g.state ?? null, by: who },
  })
  return error ? error.message : null
}
/** Keep the newest 8 example pictures per state. */
async function pruneRefs(gateId: string, state: string) {
  const { data: extra } = await db().from('gate_watch_refs').select('id').eq('gate_id', gateId).eq('state', state).order('created_at', { ascending: false }).range(8, 100)
  if (extra?.length) { const { error } = await db().from('gate_watch_refs').delete().in('id', extra.map(x => x.id)); if (error) console.error('[gates] prune refs:', error.message) }
}

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const siteId = params.id
  const a = await access(siteId)
  if (!a.view) return bad('No camera access at this property.', 403)
  let b: Record<string, unknown>
  try { b = await req.json() } catch { return bad('Bad request') }
  const action = String(b.action ?? '')
  const needSetup = ['snapshot', 'save', 'delete', 'teach', 'delete_ref', 'test_alert'].includes(action)
  if (needSetup && !a.setup) return bad('Only Gate Guard or your company admin can set up gates.', 403)
  const sbx = db()

  try {
    if (action === 'snapshot') {
      const key = String(b.camera_key ?? '')
      if (!/^(een|edge):.{1,200}$/.test(key)) return bad('Pick a camera.')
      const { frame, error, stale } = await grabFrame(siteId, key)
      if (!frame) return bad(error ?? 'No picture from that camera.', 502)
      const img = await sharp(frame).rotate().resize({ width: 1280, height: 1280, fit: 'inside' }).jpeg({ quality: 80 }).toBuffer()
      return NextResponse.json({ image: img.toString('base64'), stale: !!stale })
    }

    if (action === 'save') {
      const key = String(b.camera_key ?? '')
      const label = String(b.label ?? '').trim().slice(0, 60)
      if (!/^(een|edge):.{1,200}$/.test(key)) return bad('Pick a camera.')
      if (!label) return bad('Give the gate a name.')
      const region = Array.isArray(b.region) ? (b.region as { x: number; y: number }[]).map(p => ({ x: Math.min(1, Math.max(0, Number(p?.x))), y: Math.min(1, Math.max(0, Number(p?.y))) })).filter(p => isFinite(p.x) && isFinite(p.y)) : []
      if (region.length < 3 || region.length > 16) return bad('Outline the gate with at least 3 points.')
      const type = TYPES.includes(String(b.gate_type)) ? String(b.gate_type) : 'swing'
      const thresholdMin = Math.round(Number(b.threshold_min ?? 5))
      if (!(thresholdMin >= 1 && thresholdMin <= 1440)) return bad('Time limit must be 1–1440 minutes.')
      const phones = (Array.isArray(b.notify_phones) ? b.notify_phones : String(b.notify_phones ?? '').split(/[,;\n]/)).map(x => String(x).trim()).filter(Boolean).slice(0, 5)
      if (phones.some(p => p.replace(/\D/g, '').length < 10)) return bad('A text number doesn’t look right.')
      // Extra emails (info@gateguard.co always gets alerts, so it isn't stored).
      const emails = [...new Set((Array.isArray(b.notify_emails) ? b.notify_emails : String(b.notify_emails ?? '').split(/[,;\s]+/)).map(x => String(x).trim().toLowerCase()).filter(Boolean))].filter(e => e !== 'info@gateguard.co')
      if (emails.length > 5) return bad('Up to 5 extra emails per gate.')
      if (emails.some(e => !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e))) return bad('An email address doesn’t look right.')
      const hours = Array.isArray(b.hold_open_hours) ? (b.hold_open_hours as { days?: unknown; start?: unknown; end?: unknown }[]).slice(0, 7).map(h => ({ days: (Array.isArray(h.days) ? h.days : []).map(Number).filter(d => d >= 0 && d <= 6), start: String(h.start ?? ''), end: String(h.end ?? '') })).filter(h => h.days.length && /^\d{2}:\d{2}$/.test(h.start) && /^\d{2}:\d{2}$/.test(h.end)) : []
      const row: Record<string, unknown> = {
        site_id: siteId, camera_key: key, camera_name: String(b.camera_name ?? '').slice(0, 120) || null, label, gate_type: type, region,
        threshold_sec: thresholdMin * 60, brivo_door_id: String(b.brivo_door_id ?? '').trim() || null, hold_open_hours: hours,
        notes: String(b.notes ?? '').trim().slice(0, 300) || null, enabled: b.enabled !== false, updated_at: new Date().toISOString(),
      }
      if (b.id) {
        const g = await getGate(siteId, b.id)
        if (!g) return bad('Gate not found.', 404)
        // The old per-gate lists are only sent by the form before migration 252 — don't wipe them otherwise.
        if ('notify_phones' in b) row.notify_phones = phones
        if ('notify_emails' in b && (emails.length || 'notify_emails' in g)) row.notify_emails = emails   // column exists (migration 214) → save, incl. clearing
        // A new camera or outline makes the old example pictures meaningless.
        const moved = g.camera_key !== key || JSON.stringify(g.region) !== JSON.stringify(region)
        if (moved) { const { error } = await sbx.from('gate_watch_refs').delete().eq('gate_id', g.id); if (error) return bad(error.message, 500) }
        const { data, error } = await sbx.from('gate_watches').update({ ...row, ...(moved ? { state: 'unknown', pending_state: null, pending_count: 0, next_check_at: new Date().toISOString() } : {}) }).eq('id', g.id).select('*').single()
        if (error) return bad(error.message, 500)
        await bookGateChecks([g.id])   // Inngest only wakes when a gate is due — book its next look
        return NextResponse.json({ gate: data, refs_cleared: moved })
      }
      if (emails.length) row.notify_emails = emails
      if (phones.length) row.notify_phones = phones
      const { data, error } = await sbx.from('gate_watches').insert({ ...row, created_by: a.user.name }).select('*').single()
      if (error && /notify_emails/.test(error.message)) return bad('Emails need migration 214 — run it, or remove the emails for now.', 500)
      if (error) return bad(/does not exist/i.test(error.message) ? 'Gate Watch needs migration 210.' : error.message, 500)
      await bookGateChecks([data.id])
      return NextResponse.json({ gate: data })
    }

    // ── Who gets alerts (Gate Guard admins) ──
    if (action === 'contact_save' || action === 'contact_delete' || action === 'contact_test') {
      if (!a.alertAdmin) return bad('Only Gate Guard admins can change who gets alerts.', 403)
      const cid = typeof b.contact_id === 'string' ? b.contact_id : null
      const existing = cid ? (await sbx.from('gate_alert_contacts').select('*').eq('id', cid).eq('site_id', siteId).maybeSingle()).data : null
      if (cid && !existing) return bad('That person isn’t on this property’s list.', 404)
      if (action === 'contact_delete') {
        if (!existing) return bad('That person isn’t on this property’s list.', 404)
        const { error } = await sbx.from('gate_alert_contacts').delete().eq('id', existing.id)
        if (error) return bad(error.message, 500)
        return NextResponse.json({ ok: true })
      }
      if (action === 'contact_test') {
        if (!existing) return bad('Save this person first.')
        const { data: site } = await sbx.from('sites').select('name').eq('id', siteId).maybeSingle()
        const r = await sendContactTest(existing, site?.name ?? null, a.user.name)
        if (r.email === null && r.text === null) return bad('Turn on email or text for this person first.')
        if (r.email === false || r.text === false) return bad(r.error ?? 'The test didn’t send.', 502)
        return NextResponse.json({ ok: true, email: r.email, text: r.text })
      }
      // contact_save
      const name = String(b.name ?? '').trim().slice(0, 80) || null
      const email = String(b.email ?? '').trim().toLowerCase() || null
      const phoneRaw = String(b.phone ?? '').trim()
      const digits = phoneRaw.replace(/\D/g, '')
      if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return bad('That email doesn’t look right.')
      if (email === 'info@gateguard.co') return bad('info@gateguard.co already gets every alert.')
      if (phoneRaw && !(digits.length === 10 || (digits.length === 11 && digits.startsWith('1')))) return bad('That phone number doesn’t look right (10 digits).')
      if (!email && !phoneRaw) return bad('Add an email or a phone number.')
      const sendEmail = b.send_email !== false && !!email
      const sendText = b.send_text === true && !!phoneRaw
      if (!sendEmail && !sendText) return bad(email ? 'Turn on email or text.' : 'Turn on text for that number.')
      const allGates = b.all_gates !== false
      const gateIds = allGates ? [] : (Array.isArray(b.gate_ids) ? b.gate_ids : []).map(String)
      if (!allGates) {
        if (!gateIds.length) return bad('Pick at least one gate, or All gates.')
        const { data: own } = await sbx.from('gate_watches').select('id').eq('site_id', siteId).in('id', gateIds)
        if ((own ?? []).length !== gateIds.length) return bad('One of those gates isn’t at this property.')
      }
      // Same person twice → say so instead of sending them everything twice.
      const { data: others } = await sbx.from('gate_alert_contacts').select('id, email, phone').eq('site_id', siteId)
      const dup = (others ?? []).find(o => o.id !== existing?.id && ((email && o.email?.toLowerCase() === email) || (digits && String(o.phone ?? '').replace(/\D/g, '').slice(-10) === digits.slice(-10))))
      if (dup) return bad('That email or number is already on this list — edit that row instead.', 409)
      const row = { name, email, phone: phoneRaw || null, send_email: sendEmail, send_text: sendText, send_closed: b.send_closed !== false, all_gates: allGates, gate_ids: gateIds, active: b.active !== false, updated_at: new Date().toISOString() }
      const q = existing
        ? sbx.from('gate_alert_contacts').update(row).eq('id', existing.id).select('*').single()
        : sbx.from('gate_alert_contacts').insert({ ...row, site_id: siteId, created_by: a.user.name }).select('*').single()
      const { data, error } = await q
      if (error) return bad(/gate_alert_contacts|does not exist|schema cache/i.test(error.message) ? 'Who gets alerts needs migration 252 — run it on this database.' : error.message, 500)
      return NextResponse.json({ contact: data })
    }

    if (action === 'delete') {
      const g = await getGate(siteId, b.id); if (!g) return bad('Gate not found.', 404)
      const { error } = await sbx.from('gate_watches').delete().eq('id', g.id)
      if (error) return bad(error.message, 500)
      return NextResponse.json({ ok: true })
    }

    if (action === 'teach') {
      const g = await getGate(siteId, b.id); if (!g) return bad('Gate not found.', 404)
      const state = b.state === 'open' ? 'open' : b.state === 'closed' ? 'closed' : null
      if (!state) return bad('Say whether the gate is open or closed.')
      // An uploaded picture (a full frame from this same camera, e.g. saved from Eagle Eye),
      // or the camera's picture right now.
      let frame: Buffer | null = null
      if (typeof b.image === 'string' && b.image) {
        const raw = Buffer.from(b.image.replace(/^data:image\/\w+;base64,/, ''), 'base64')
        if (raw.length < 1000 || raw.length > 8_000_000) return bad('That picture is too small or too big (8 MB max).')
        try { frame = await sharp(raw).rotate().jpeg({ quality: 90 }).toBuffer() } catch { return bad('That file isn’t a picture we can read (use JPG or PNG).') }
      } else {
        const got = await grabFrame(siteId, g.camera_key)
        if (!got.frame) return bad(got.error ?? 'No picture from the camera.', 502)
        if (got.stale) return bad('Eagle Eye only gave an old stored picture, not the live one. Upload a picture of the gate instead.', 502)
        frame = got.frame
      }
      const crop = await cropGate(frame, gateInfo(g).region)
      const image = (await sharp(crop).jpeg({ quality: 80 }).toBuffer()).toString('base64')
      const { data, error } = await sbx.from('gate_watch_refs').insert({ gate_id: g.id, state, image, sig: await signature(crop, gateInfo(g).region), source: 'setup', created_by: a.user.name }).select('id, state, image, source, created_at').single()
      if (error) return bad(error.message, 500)
      // Keep the newest 8 per state.
      const { data: extra } = await sbx.from('gate_watch_refs').select('id').eq('gate_id', g.id).eq('state', state).order('created_at', { ascending: false }).range(8, 100)
      if (extra?.length) { const { error: dErr } = await sbx.from('gate_watch_refs').delete().in('id', extra.map(x => x.id)); if (dErr) console.error('[gates] prune refs:', dErr.message) }
      const { error: uErr } = await sbx.from('gate_watches').update({ next_check_at: new Date().toISOString() }).eq('id', g.id)
      if (uErr) console.error('[gates] reschedule:', uErr.message)
      else await bookGateChecks([g.id])
      return NextResponse.json({ ref: data })
    }

    if (action === 'delete_ref') {
      const id = String(b.ref_id ?? '')
      const { data: r } = await sbx.from('gate_watch_refs').select('id, gate_id').eq('id', id).maybeSingle()
      if (!r || !(await getGate(siteId, r.gate_id))) return bad('Picture not found.', 404)
      const { error } = await sbx.from('gate_watch_refs').delete().eq('id', id)
      if (error) return bad(error.message, 500)
      return NextResponse.json({ ok: true })
    }

    if (action === 'test' || action === 'check_now') {
      const g = await getGate(siteId, b.id); if (!g) return bad('Gate not found.', 404)
      const { frame, error: fErr, stale, source } = await grabFrame(siteId, g.camera_key)
      if (!frame) return bad(fErr ?? 'No picture from the camera.', 502)
      if (action === 'check_now') {
        // Check now (e.g. after a repair) settles on one confident reading and resets the schedule.
        if (stale) return bad('Eagle Eye only gave an old stored picture, so this check was skipped. Try again in a minute.', 502)
        const r = await checkAndApply(g, frame, new Date(), { manual: true, source })
        await bookGateChecks([g.id])
        const { crop, sig, ...rest } = r.result; void sig
        return NextResponse.json({ ...rest, state: r.state, alerted: r.alerted, cleared: r.cleared, why: r.why ?? null, image: crop.toString('base64') })
      }
      const settled = g.state === 'open' || g.state === 'left_open' ? 'open' : g.state === 'closed' ? 'closed' : null
      const r = await judgeGate(frame, gateInfo(g), await loadRefs(g.id), settled, { allowQuick: b.ai !== true })
      const { crop, sig, ...rest } = r; void sig
      return NextResponse.json({ ...rest, image: crop.toString('base64') })
    }

    if (action === 'test_alert') {
      const g = await getGate(siteId, b.id); if (!g) return bad('Gate not found.', 404)
      const { data: site } = await sbx.from('sites').select('name').eq('id', siteId).maybeSingle()
      const r = await sendGateTestEmail(g, site?.name ?? null, a.user.name)
      if (!r.ok) return bad(/RESEND_API_KEY/.test(r.error ?? '') ? 'Email isn’t set up (RESEND_API_KEY is missing in Vercel).' : `The email didn’t send: ${r.error ?? 'unknown error'}`, 502)
      return NextResponse.json({ ok: true, sent_to: r.to })
    }

    if (action === 'confirm') {
      const g = await getGate(siteId, b.id); if (!g) return bad('Gate not found.', 404)
      const state = g.state === 'open' || g.state === 'left_open' ? 'open' : g.state === 'closed' ? 'closed' : null
      if (!state) return bad('It hasn’t decided open or closed yet — use It’s open / It’s closed instead.')
      if (!g.last_frame) return bad('No recent picture to learn from — run a check first.')
      if (await alreadyRated(siteId, g)) return bad('This reading was already marked. Check again for a new one.', 409)
      const ref = { gate_id: g.id, state, image: g.last_frame, sig: await signature(Buffer.from(g.last_frame, 'base64'), gateInfo(g).region), source: 'confirmed', created_by: a.user.name }
      let { error } = await sbx.from('gate_watch_refs').insert(ref)
      // Before migration 215 the table only allows 'setup' / 'feedback' — save it as feedback then.
      if (error && /source_check/.test(error.message)) ({ error } = await sbx.from('gate_watch_refs').insert({ ...ref, source: 'feedback' }))
      if (error) return bad(error.message, 500)
      await pruneRefs(g.id, state)
      const lErr = await logFeedback(siteId, g, true, a.user.name)
      if (lErr) return bad(`Saved the picture, but not the answer: ${lErr}`, 500)
      return NextResponse.json({ ok: true, state: g.state })
    }

    if (action === 'feedback') {
      const g = await getGate(siteId, b.id); if (!g) return bad('Gate not found.', 404)
      const correct = b.correct === 'open' ? 'open' : b.correct === 'closed' ? 'closed' : null
      if (!correct) return bad('Say whether the gate was open or closed.')
      if (!g.last_frame) return bad('No recent picture to learn from — run a check first.')
      const teachOnly = b.teach_only === true
      if (!teachOnly && await alreadyRated(siteId, g)) return bad('This reading was already marked. Check again for a new one.', 409)
      const buf = Buffer.from(g.last_frame, 'base64')
      const { error } = await sbx.from('gate_watch_refs').insert({ gate_id: g.id, state: correct, image: g.last_frame, sig: await signature(buf, gateInfo(g).region), source: 'feedback', created_by: a.user.name })
      if (error) return bad(error.message, 500)
      await pruneRefs(g.id, correct)
      if (!teachOnly) { const lErr = await logFeedback(siteId, g, false, a.user.name); if (lErr) console.error('[gates] feedback log:', lErr) }
      const now = new Date().toISOString()
      const thrMs = Math.max(60, Number(g.threshold_sec ?? 300)) * 1000
      // "No, it's closed" → back to the closed schedule (hourly). "No, it's open" → keep the time it was first seen open, recheck at the limit.
      const patch: Record<string, unknown> = { pending_state: null, pending_count: 0, pending_since: null, unclear_count: 0, next_check_at: new Date(Date.now() + CLOSED_SEC * 1000).toISOString() }
      if (correct === 'closed' && g.state !== 'closed') {
        patch.state = 'closed'; patch.state_since = now; patch.open_since = null; patch.alerted_at = null
        if (g.incident_id) {
          const { error: iErr } = await sbx.from('incidents').update({ status: 'resolved', resolved_at: now, updated_at: now, description: `Closed by ${a.user.name}: the Gate AI was wrong (gate was closed). Saved as a lesson.` }).eq('id', g.incident_id)
          if (iErr) return bad(`Couldn’t close the Fault: ${iErr.message}`, 500)
          patch.incident_id = null
        }
      } else if (correct === 'open' && g.state !== 'open' && g.state !== 'left_open') {
        const since = g.pending_state === 'open' && g.pending_since ? g.pending_since : now
        patch.state = 'open'; patch.state_since = since; patch.open_since = since
        patch.next_check_at = new Date(Math.max(Date.now() + 60e3, Date.parse(since) + thrMs + 60e3)).toISOString()
      }
      const { error: uErr } = await sbx.from('gate_watches').update(patch).eq('id', g.id)
      if (uErr) return bad(uErr.message, 500)
      await bookGateChecks([g.id])
      await recordDowntime(g, g.state, String(patch.state ?? g.state), new Date())
      return NextResponse.json({ ok: true, state: patch.state ?? g.state })
    }

    return bad('Unknown action')
  } catch (e) {
    return bad(e instanceof Error ? e.message : 'Gate Watch failed', 502)
  }
}
