// ════════════════════════════════════════════════════════════════════════════
// Two-way Google Calendar sync (rewritten Dec 8 2026).
//
//   PULL : the person's Google Calendar (next 30 days) → gcal_events
//   PUSH : what's on THEIR plate → their Google Calendar
//     • tasks (todos) with a due date, not done — on the calendar of the person it's
//       assigned to (or who made it, if no one is assigned)
//     • jobs (work_orders) with a scheduled date, not finished — only the person assigned
//       (assigned_to profile, or the technician's own login)
//     • deal / lead steps (crm_activities: meetings, calls, visits, demos, tasks …) with a
//       date and time, not done — on the calendar of the person who added them
//     • Nexus calendar events (calendar_events) — the person who made them
//   Anything that's done, deleted, reassigned or undated comes OFF their Google Calendar.
//
// Pushed right away when a task / event / step / job is created, changed, finished or
// deleted (syncTodoNow, syncEventNow, syncActivityNow, syncWorkOrderNow, remove*), and again
// by the 15-minute Inngest pass (syncUserCalendar) to catch anything missed.
// Google's error is kept (status + message) instead of being thrown away, so "Sync now" can
// say what went wrong (e.g. the Google sign-in expired → reconnect).
// Mapping: gcal_events (user_id, source_type todo|work_order|activity, source_id, gcal_event_id);
// calendar_events keeps its own external_event_id. Times are sent in Eastern time.
// ════════════════════════════════════════════════════════════════════════════
import { createClient, SupabaseClient } from '@supabase/supabase-js'
import { etMidnight } from '@/lib/tz'

function db(): SupabaseClient {
  return createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!)
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>
const TZ = 'America/New_York'
const GCAL = 'https://www.googleapis.com/calendar/v3/calendars/primary/events'
const DONE_TODO = ['done', 'cancelled', 'canceled', 'archived']
const DONE_WO = ['completed', 'complete', 'closed', 'done', 'cancelled', 'canceled', 'invoiced']
/** Deal / lead steps that belong on a calendar (not notes, emails or stage moves). */
const CAL_ACTIVITY = ['meeting', 'call', 'visit', 'demo', 'site_walk', 'task', 'follow_up', 'followup']
const ACT_LABEL: Record<string, string> = { meeting: 'Meeting', call: 'Call', visit: 'Visit', demo: 'Demo', site_walk: 'Site walk', task: 'Task', follow_up: 'Follow-up', followup: 'Follow-up' }
const APP_URL = () => (process.env.NEXT_PUBLIC_APP_URL || 'https://portal.gateguard.co').replace(/\/+$/, '')

export async function getGcalAccessToken(refreshToken: string): Promise<{ token: string | null; error?: string }> {
  const clientId = process.env.GOOGLE_CALENDAR_CLIENT_ID
  const clientSecret = process.env.GOOGLE_CALENDAR_CLIENT_SECRET
  if (!clientId || !clientSecret) return { token: null, error: 'Google Calendar isn’t set up on the server (GOOGLE_CALENDAR_CLIENT_ID / SECRET missing).' }
  try {
    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, refresh_token: refreshToken, grant_type: 'refresh_token' }).toString(),
      signal: AbortSignal.timeout(10000),
    })
    const text = await res.text()
    if (!res.ok || /"error"/.test(text)) {
      if (/invalid_grant/.test(text)) return { token: null, error: 'Your Google Calendar sign-in expired — reconnect Google Calendar.' }
      return { token: null, error: `Google sign-in failed (${res.status}): ${text.slice(0, 120)}` }
    }
    return { token: (JSON.parse(text) as { access_token?: string }).access_token ?? null }
  } catch (e) { return { token: null, error: `Google sign-in failed: ${String(e).slice(0, 120)}` } }
}

/** A connected person's Google access token (null + why when not connected / expired). */
async function tokenFor(userId: string): Promise<{ token: string | null; error?: string; connected: boolean }> {
  const { data, error } = await db().from('user_settings').select('gcal_refresh_token').eq('user_id', userId).maybeSingle()
  if (error) return { token: null, error: error.message, connected: false }
  if (!data?.gcal_refresh_token) return { token: null, error: 'not connected', connected: false }
  const t = await getGcalAccessToken(data.gcal_refresh_token)
  return { ...t, connected: true }
}

// ── Google calls ─────────────────────────────────────────────────────────────
async function gErr(res: Response) {
  const t = await res.text().catch(() => '')
  let msg = t.slice(0, 160)
  try { msg = (JSON.parse(t) as { error?: { message?: string } }).error?.message ?? msg } catch { /* keep text */ }
  return `Google ${res.status}: ${msg}`
}
/** Create or update one Google event. A Google event deleted by hand (404/410) is made again. */
async function putEvent(token: string, body: Row, existingId?: string | null): Promise<{ id: string | null; error?: string; created: boolean }> {
  try {
    if (existingId) {
      const r = await fetch(`${GCAL}/${encodeURIComponent(existingId)}`, { method: 'PUT', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(10000) })
      if (r.ok) return { id: existingId, created: false }
      if (r.status !== 404 && r.status !== 410) return { id: null, error: await gErr(r), created: false }
    }
    const r = await fetch(GCAL, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(10000) })
    if (!r.ok) return { id: null, error: await gErr(r), created: false }
    const j = await r.json().catch(() => ({})) as { id?: string }
    return { id: j.id ?? null, created: true, ...(j.id ? {} : { error: 'Google returned no event id' }) }
  } catch (e) { return { id: null, error: `Google: ${String(e).slice(0, 120)}`, created: false } }
}
async function deleteEvent(token: string, id: string): Promise<string | null> {
  try {
    const r = await fetch(`${GCAL}/${encodeURIComponent(id)}`, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10000) })
    if (r.ok || r.status === 404 || r.status === 410) return null
    return await gErr(r)
  } catch (e) { return `Google: ${String(e).slice(0, 120)}` }
}

// ── Dates (Eastern) ──────────────────────────────────────────────────────────
const ymd = (d: Date) => d.toLocaleDateString('en-CA', { timeZone: TZ })
const nextDay = (day: string) => { const d = new Date(`${day}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + 1); return d.toISOString().slice(0, 10) }
const addMin = (day: string, hhmm: string, min: number) => {
  const [h, m] = hhmm.split(':').map(Number); const t = h * 60 + m + min
  const dd = Math.floor(t / 1440); const r = ((t % 1440) + 1440) % 1440
  let d = day; for (let i = 0; i < dd; i++) d = nextDay(d)
  return `${d}T${String(Math.floor(r / 60)).padStart(2, '0')}:${String(r % 60).padStart(2, '0')}:00`
}

/** "2026-12-09T09:30:00" (Eastern wall time) or a full ISO time → UTC ISO. */
function toUtc(v: unknown): string {
  const s = String(v ?? '')
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(s)) {
    const [h, m] = s.slice(11, 16).split(':').map(Number)
    return new Date(etMidnight(s.slice(0, 10)).getTime() + (h * 60 + m) * 60000).toISOString()
  }
  const d = new Date(s)
  return isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString()
}

// ── What each thing looks like on Google ─────────────────────────────────────
function todoBody(t: Row): Row {
  const day = String(t.due_date).slice(0, 10)
  return { summary: `[Task] ${t.title}`, description: `GateGuard task · ${String(t.status ?? 'open').replace(/_/g, ' ')}${t.priority ? ` · ${t.priority} priority` : ''}\n${APP_URL()}/?task=${t.id}`, start: { date: day }, end: { date: nextDay(day) } }
}
function woBody(w: Row, site: string | null): Row {
  const day = String(w.scheduled_date).slice(0, 10)
  const time = w.scheduled_time ? String(w.scheduled_time).slice(0, 5) : null
  const desc = `GateGuard job${w.wo_number ? ` #${w.wo_number}` : ''} · ${String(w.status ?? 'open').replace(/_/g, ' ')}${site ? ` · ${site}` : ''}\n${APP_URL()}/?tab=jobs&job=${w.id}`
  const summary = `[Job] ${w.title}${site ? ` — ${site}` : ''}`
  if (!time || !/^\d{2}:\d{2}$/.test(time)) return { summary, description: desc, start: { date: day }, end: { date: nextDay(day) } }
  return { summary, description: desc, start: { dateTime: `${day}T${time}:00`, timeZone: TZ }, end: { dateTime: addMin(day, time, Math.max(30, Number(w.estimated_minutes ?? 60) || 60)), timeZone: TZ } }
}
function activityBody(a: Row, where: string | null): Row {
  const start = new Date(a.due_at)
  const end = new Date(start.getTime() + Math.max(15, Number(a.duration_min ?? 0) || (a.type === 'call' ? 15 : 60)) * 60000)
  const link = a.opportunity_id ? `${APP_URL()}/?deal=${a.opportunity_id}` : a.lead_id ? `${APP_URL()}/?tab=opps&lead=${a.lead_id}` : APP_URL()
  return {
    summary: `${ACT_LABEL[a.type] ?? 'Step'}: ${a.subject}${where ? ` — ${where}` : ''}`,
    description: [a.contact_name ? `With ${a.contact_name}` : null, a.body ?? null, link].filter(Boolean).join('\n'),
    start: { dateTime: start.toISOString(), timeZone: TZ }, end: { dateTime: end.toISOString(), timeZone: TZ },
  }
}
function eventBody(e: Row): Row {
  if (e.is_all_day) {
    const s = String(e.start_time).slice(0, 10); let en = String(e.end_time ?? e.start_time).slice(0, 10)
    if (en <= s) en = nextDay(s)
    return { summary: e.title, description: e.description ?? '', location: e.location ?? '', start: { date: s }, end: { date: en } }
  }
  const s = new Date(e.start_time); const en = e.end_time ? new Date(e.end_time) : new Date(s.getTime() + 3600000)
  return { summary: e.title, description: e.description ?? '', location: e.location ?? '', start: { dateTime: s.toISOString(), timeZone: TZ }, end: { dateTime: (en > s ? en : new Date(s.getTime() + 3600000)).toISOString(), timeZone: TZ } }
}

// ── Who it belongs to (Clerk user id = user_settings.user_id) ─────────────────
const profileCache = new Map<string, string | null>()
async function clerkOfProfile(profileId: string | null | undefined): Promise<string | null> {
  if (!profileId) return null
  if (String(profileId).startsWith('user_')) return String(profileId)        // already a Clerk id
  if (profileCache.has(profileId)) return profileCache.get(profileId) ?? null
  const { data } = await db().from('profiles').select('clerk_user_id').eq('id', profileId).maybeSingle()
  const id = (data?.clerk_user_id as string | undefined) ?? null
  profileCache.set(profileId, id); return id
}
async function clerkOfTech(techId: string | null | undefined): Promise<string | null> {
  if (!techId) return null
  const { data } = await db().from('technicians').select('clerk_user_id').eq('id', techId).maybeSingle()
  return (data?.clerk_user_id as string | undefined) ?? null
}
const todoOwner = (t: Row) => (t.assigned_to || t.created_by || null) as string | null
async function woOwner(w: Row) { return (await clerkOfProfile(w.assigned_to)) ?? (await clerkOfTech(w.assignee_id)) }
const actOwner = (a: Row) => clerkOfProfile(a.created_by)

const todoOk = (t: Row | null) => !!t && !!t.due_date && !DONE_TODO.includes(String(t.status ?? '').toLowerCase())
const woOk = (w: Row | null) => !!w && !!w.scheduled_date && !DONE_WO.includes(String(w.status ?? '').toLowerCase())
const actOk = (a: Row | null) => !!a && !!a.due_at && !a.completed_at && CAL_ACTIVITY.includes(String(a.type ?? '').toLowerCase())
  // lead "Follow-up scheduled" steps also make a task — the task carries it, so don't add it twice
  && !(a.lead_id && /^Follow-up scheduled$/i.test(String(a.subject ?? '')))
// 'schedule' = booked through the website scheduler, which already put it on Google itself.
const evOk = (e: Row | null) => !!e && e.source !== 'google' && e.source !== 'schedule' && !/cancel/i.test(String(e.status ?? ''))

// ── One mapped item (todo / work_order / activity) ───────────────────────────
type SourceType = 'todo' | 'work_order' | 'activity'
type Result = { ok: boolean; error?: string; action?: 'added' | 'updated' | 'removed' | 'skipped' }

/** Put one item on its owner's calendar, or take it off anyone it no longer belongs to. */
async function syncMapped(type: SourceType, id: string, item: Row | null, eligible: boolean, owner: string | null, body: () => Promise<Row> | Row, preToken?: { userId: string; token: string }): Promise<Result> {
  const sb = db()
  const { data: maps, error: mErr } = await sb.from('gcal_events').select('id, user_id, gcal_event_id').eq('source_type', type).eq('source_id', id)
  if (mErr) return { ok: false, error: mErr.message }
  let out: Result = { ok: true, action: 'skipped' }
  // Off the calendars of anyone it no longer belongs to (done, deleted, reassigned, no date).
  for (const m of (maps ?? []) as Row[]) {
    if (eligible && m.user_id === owner) continue
    const tk = preToken && preToken.userId === m.user_id ? { token: preToken.token } : await tokenFor(m.user_id)
    if (tk.token) { const e = await deleteEvent(tk.token, m.gcal_event_id); if (e) { out = { ok: false, error: e }; continue } }
    const { error } = await sb.from('gcal_events').delete().eq('id', m.id)
    if (error) out = { ok: false, error: error.message }; else if (out.ok) out = { ok: true, action: 'removed' }
  }
  if (!eligible || !owner || !item) return out
  const tk = preToken && preToken.userId === owner ? { token: preToken.token, connected: true } : await tokenFor(owner)
  if (!tk.token) return tk.connected ? { ok: false, error: tk.error } : out   // owner hasn't connected Google — nothing to do
  const mine = ((maps ?? []) as Row[]).find(m => m.user_id === owner)
  const b = await body()
  const r = await putEvent(tk.token, b, mine?.gcal_event_id)
  if (!r.id) return { ok: false, error: r.error }
  const row = {
    user_id: owner, gcal_event_id: r.id, gcal_calendar_id: 'primary', title: b.summary, source_type: type, source_id: id,
    start_time: b.start?.date ? `${b.start.date}T00:00:00Z` : toUtc(b.start?.dateTime),
    end_time: b.end?.date ? `${b.end.date}T00:00:00Z` : toUtc(b.end?.dateTime),
    is_all_day: !!b.start?.date, status: 'confirmed', synced_at: new Date().toISOString(),
  }
  const { error } = mine
    ? await sb.from('gcal_events').update(row).eq('id', (mine as Row).id)
    : await sb.from('gcal_events').upsert(row, { onConflict: 'user_id,gcal_event_id' })
  if (error) return { ok: false, error: error.message }
  return { ok: true, action: mine ? 'updated' : 'added' }
}

const siteName = async (siteId: string | null | undefined) => {
  if (!siteId) return null
  const { data } = await db().from('sites').select('name').eq('id', siteId).maybeSingle()
  return (data?.name as string | undefined) ?? null
}

// ── Right-away syncs (called by the API routes; never throw) ──────────────────
async function safe(label: string, fn: () => Promise<Result>): Promise<Result> {
  try { const r = await fn(); if (!r.ok && r.error) console.error(`[gcal] ${label}:`, r.error); return r }
  catch (e) { console.error(`[gcal] ${label}:`, e); return { ok: false, error: String(e) } }
}

/** A task was created / changed / finished / deleted. */
export function syncTodoNow(todoId: string) {
  return safe(`task ${todoId}`, async () => {
    const { data: t } = await db().from('todos').select('id, title, due_date, status, priority, assigned_to, created_by').eq('id', todoId).maybeSingle()
    return syncMapped('todo', todoId, t, todoOk(t), t ? todoOwner(t) : null, () => todoBody(t as Row))
  })
}
/** Kept for older callers. */
export async function pushTodoToGcal(_userId: string, todo: { id: string }): Promise<void> { await syncTodoNow(todo.id) }

/** A job's date, time, status or assignee changed. */
export function syncWorkOrderNow(woId: string) {
  return safe(`job ${woId}`, async () => {
    const { data: w } = await db().from('work_orders').select('id, wo_number, title, status, site_id, scheduled_date, scheduled_time, assigned_to, assignee_id').eq('id', woId).maybeSingle()
    const owner = w ? await woOwner(w) : null
    return syncMapped('work_order', woId, w, woOk(w), owner, async () => woBody(w as Row, await siteName(w?.site_id)))
  })
}

/** A deal / lead step (meeting, call, visit …) was added, finished or deleted. */
export function syncActivityNow(activityId: string) {
  return safe(`step ${activityId}`, async () => {
    const { data: a } = await db().from('crm_activities').select('*').eq('id', activityId).maybeSingle()
    const owner = a ? await actOwner(a) : null
    return syncMapped('activity', activityId, a, actOk(a), owner, async () => activityBody(a as Row, await whereOf(a as Row)))
  })
}
async function whereOf(a: Row): Promise<string | null> {
  if (a.opportunity_id) { const { data } = await db().from('opportunities').select('name').eq('id', a.opportunity_id).maybeSingle(); return (data?.name as string) ?? null }
  if (a.lead_id) { const { data } = await db().from('leads').select('property_name, company_name').eq('id', a.lead_id).maybeSingle(); return (data?.property_name || data?.company_name || null) as string | null }
  return null
}

/** A Nexus calendar event was created or changed. */
export function syncEventNow(eventId: string) {
  return safe(`event ${eventId}`, async () => {
    const sb = db()
    const { data: e } = await sb.from('calendar_events').select('*').eq('id', eventId).maybeSingle()
    if (!e || !e.user_id) return { ok: true, action: 'skipped' }
    const tk = await tokenFor(e.user_id)
    if (!tk.token) return tk.connected ? { ok: false, error: tk.error } : { ok: true, action: 'skipped' }
    if (!evOk(e)) {
      if (!e.external_event_id) return { ok: true, action: 'skipped' }
      const err = await deleteEvent(tk.token, e.external_event_id)
      if (err) return { ok: false, error: err }
      const { error } = await sb.from('calendar_events').update({ external_event_id: null, sync_status: 'not_synced' }).eq('id', e.id)
      return error ? { ok: false, error: error.message } : { ok: true, action: 'removed' }
    }
    const had = e.external_event_id as string | null
    const r = await putEvent(tk.token, eventBody(e), had)
    if (!r.id) {
      const { error: sErr } = await sb.from('calendar_events').update({ sync_status: 'error' }).eq('id', e.id)
      if (sErr) console.error('[gcal] event status:', sErr.message)
      return { ok: false, error: r.error }
    }
    const { error } = await sb.from('calendar_events').update({ external_event_id: r.id, external_calendar_id: 'primary', sync_status: 'synced' }).eq('id', e.id)
    return error ? { ok: false, error: error.message } : { ok: true, action: had && !r.created ? 'updated' : 'added' }
  })
}
/** A Nexus calendar event is about to be deleted — take it off Google first (pass the row). */
export function removeEventNow(e: { user_id?: string | null; external_event_id?: string | null }) {
  return safe('event delete', async () => {
    if (!e?.user_id || !e.external_event_id) return { ok: true, action: 'skipped' }
    const tk = await tokenFor(e.user_id)
    if (!tk.token) return { ok: true, action: 'skipped' }
    const err = await deleteEvent(tk.token, e.external_event_id)
    return err ? { ok: false, error: err } : { ok: true, action: 'removed' }
  })
}
/** A task / step / job was deleted — take it off every calendar it was on. */
export function removeMappedNow(type: SourceType, id: string) {
  return safe(`${type} delete ${id}`, () => syncMapped(type, id, null, false, null, () => ({})))
}

// ── The full pass for one person (15-minute Inngest + "Sync now") ─────────────
type SyncResult = { ok: boolean; pulled: number; pushed: number; removed: number; pull_errors: number; push_errors: number; error?: string; diagnostics: string[]; errors: string[] }

export async function syncUserCalendar(userId: string): Promise<SyncResult> {
  const diagnostics: string[] = []
  const errors: string[] = []
  const supabase = db()
  const res: SyncResult = { ok: false, pulled: 0, pushed: 0, removed: 0, pull_errors: 0, push_errors: 0, diagnostics, errors }

  const tk = await tokenFor(userId)
  if (!tk.connected) { res.error = 'not connected'; return res }
  if (!tk.token) { res.error = tk.error ?? 'Google sign-in failed'; return res }
  const token = tk.token
  const pre = { userId, token }

  const now = new Date()
  const future = new Date(); future.setDate(future.getDate() + 60)
  const today = ymd(now)
  const yesterday = ymd(new Date(now.getTime() - 864e5))
  const futureDay = ymd(future)

  // ── PULL ───────────────────────────────────────────────────────────────────
  try {
    const r = await fetch(`${GCAL}?` + new URLSearchParams({ timeMin: now.toISOString(), timeMax: new Date(now.getTime() + 30 * 864e5).toISOString(), singleEvents: 'true', orderBy: 'startTime', maxResults: '250' }), { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15000) })
    if (r.ok) {
      const items: Row[] = (await r.json()).items ?? []
      for (const item of items) {
        const isAllDay = !!item.start?.date && !item.start?.dateTime
        const startIso = item.start?.dateTime ?? (item.start?.date ? `${item.start.date}T00:00:00Z` : null)
        const endIso = item.end?.dateTime ?? (item.end?.date ? `${item.end.date}T00:00:00Z` : null)
        if (!startIso || !endIso) continue
        const { error: e } = await supabase.from('gcal_events').upsert({
          user_id: userId, gcal_event_id: item.id, gcal_calendar_id: 'primary',
          title: item.summary ?? '(No title)', description: item.description ?? null, location: item.location ?? null,
          start_time: startIso, end_time: endIso, is_all_day: isAllDay, status: item.status ?? 'confirmed',
          html_link: item.htmlLink ?? null, organizer_email: item.organizer?.email ?? null, attendees: item.attendees ?? null,
          synced_at: new Date().toISOString(),
        }, { onConflict: 'user_id,gcal_event_id' })
        if (e) res.pull_errors++; else res.pulled++
      }
      diagnostics.push(`pull: ${res.pulled} stored`)
    } else { const m = await gErr(r); errors.push(`Reading your Google Calendar: ${m}`); diagnostics.push(`pull failed: ${m}`) }
  } catch (e) { diagnostics.push(`pull exception: ${String(e).slice(0, 80)}`) }

  const tally = (r: Result, what: string) => {
    if (!r.ok) { res.push_errors++; if (r.error && errors.length < 8) errors.push(`${what}: ${r.error}`) }
    else if (r.action === 'added' || r.action === 'updated') res.pushed++
    else if (r.action === 'removed') res.removed++
  }

  // ── PUSH: my tasks (assigned to me, or mine with no one assigned) ──────────
  const { data: todos, error: tErr } = await supabase.from('todos')
    .select('id, title, due_date, status, priority, assigned_to, created_by')
    .not('due_date', 'is', null).gte('due_date', yesterday).lte('due_date', futureDay)
    .or(`assigned_to.eq.${userId},and(assigned_to.is.null,created_by.eq.${userId})`)
  if (tErr) errors.push(`tasks: ${tErr.message}`)
  const seen = { todo: new Set<string>(), work_order: new Set<string>(), activity: new Set<string>() }
  for (const t of (todos ?? []) as Row[]) {
    if (!todoOk(t)) continue
    seen.todo.add(t.id)
    tally(await syncMapped('todo', t.id, t, true, userId, () => todoBody(t), pre), `Task “${t.title}”`)
  }

  // ── PUSH: my jobs ─────────────────────────────────────────────────────────
  const { data: prof } = await supabase.from('profiles').select('id').eq('clerk_user_id', userId)
  const { data: techs } = await supabase.from('technicians').select('id').eq('clerk_user_id', userId)
  const profIds = ((prof ?? []) as Row[]).map(p => p.id), techIds = ((techs ?? []) as Row[]).map(t => t.id)
  if (profIds.length || techIds.length) {
    const ors = [profIds.length ? `assigned_to.in.(${profIds.join(',')})` : null, techIds.length ? `assignee_id.in.(${techIds.join(',')})` : null].filter(Boolean).join(',')
    const { data: wos, error: wErr } = await supabase.from('work_orders')
      .select('id, wo_number, title, status, site_id, scheduled_date, scheduled_time, assigned_to, assignee_id')
      .not('scheduled_date', 'is', null).gte('scheduled_date', yesterday).lte('scheduled_date', futureDay).or(ors)
    if (wErr) errors.push(`jobs: ${wErr.message}`)
    for (const w of (wos ?? []) as Row[]) {
      if (!woOk(w)) continue
      if ((await woOwner(w)) !== userId) continue          // assigned to someone else's login first
      seen.work_order.add(w.id)
      tally(await syncMapped('work_order', w.id, w, true, userId, async () => woBody(w, await siteName(w.site_id)), pre), `Job “${w.title}”`)
    }
  }

  // ── PUSH: my deal / lead steps (meetings, calls, visits …) ──────────────────
  const mine = [userId, ...profIds]
  const { data: acts, error: aErr } = await supabase.from('crm_activities').select('*')
    .in('created_by', mine).is('completed_at', null).not('due_at', 'is', null)
    .gte('due_at', new Date(now.getTime() - 864e5).toISOString()).lte('due_at', future.toISOString())
  if (aErr) errors.push(`deal steps: ${aErr.message}`)
  for (const a of (acts ?? []) as Row[]) {
    if (!actOk(a)) continue
    seen.activity.add(a.id)
    tally(await syncMapped('activity', a.id, a, true, userId, async () => activityBody(a, await whereOf(a)), pre), `Step “${a.subject}”`)
  }

  // ── Take off anything of mine that's done, deleted, reassigned or undated ──
  const { data: maps } = await supabase.from('gcal_events').select('source_type, source_id').eq('user_id', userId).in('source_type', ['todo', 'work_order', 'activity']).gte('start_time', new Date(now.getTime() - 2 * 864e5).toISOString())
  for (const m of (maps ?? []) as Row[]) {
    const type = m.source_type as SourceType
    if (!m.source_id || seen[type]?.has(m.source_id)) continue
    // Not in today's list — recheck that one item on its own (it may just be past the 60-day window).
    if (type === 'todo') tally(await syncTodoNow(m.source_id), 'Task')
    else if (type === 'work_order') tally(await syncWorkOrderNow(m.source_id), 'Job')
    else tally(await syncActivityNow(m.source_id), 'Step')
  }

  // ── PUSH: my Nexus calendar events ─────────────────────────────────────────
  const { data: events, error: eErr } = await supabase.from('calendar_events').select('id, external_event_id, source, status')
    .eq('user_id', userId).or('source.is.null,source.not.in.(google,schedule)').gte('start_time', new Date(now.getTime() - 864e5).toISOString()).lte('start_time', future.toISOString())
  if (eErr) errors.push(`events: ${eErr.message}`)
  for (const ev of (events ?? []) as Row[]) tally(await syncEventNow(ev.id), 'Event')

  diagnostics.push(`push: ${res.pushed} sent, ${res.removed} removed, ${res.push_errors} failed`)
  const { error: sErr } = await supabase.from('user_settings').upsert({ user_id: userId, gcal_last_synced_at: new Date().toISOString() }, { onConflict: 'user_id' })
  if (sErr) diagnostics.push(`last-synced stamp: ${sErr.message}`)
  res.ok = true
  return res
}
