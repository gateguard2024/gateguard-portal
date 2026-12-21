/**
 * Passes — Access-Levels-and-Guest-Rules.md (migration 248).
 *  - Staff (Nexus, later Manager) send passes to guests, vendors, staff and short-term renters.
 *  - Residents / household / vendors send GUEST passes from the app only if their user type is allowed,
 *    for no longer than the property's max days, and no more than max active at once.
 *  - A guest whose pass ran out is LOCKED: no host can send them a new pass until staff approve.
 *  - No Brivo Mobile Passes (decided 2026-12-01). Guests and short-term renters get a GateGuard LINK
 *    pass (/pass/<token>) checked on every open; vendors and staff get the GateGuard Access app with an
 *    end date. Brivo is only the door hardware we open through its API. We email the pass — only when
 *    someone presses Send.
 * Nothing here runs on a timer; expiry is worked out when passes are listed or created.
 */
import { createServiceClient } from '@/lib/supabase'
import { getSiteBrivoToken, unlockBrivoDoor } from '@/lib/brivo'
import { sendEmail } from '@/lib/email-sender'
import { renderGuestPassEmail } from '@/lib/guest-pass-email'
import { ensureResidentLogin } from '@/lib/resident-login'
import { activeAccessRows } from '@/lib/mobile-resident'
import { logAccessChanges, sourceOf, type AccessChange } from '@/lib/access-changes'
import { sendResidentWelcome } from '@/lib/resident-welcome-send'

export type PassType = 'guest' | 'vendor' | 'staff' | 'short_term'
export type HostType = 'resident' | 'household' | 'vendor' | 'short_term' | 'staff'
export interface GuestRule { allow: boolean; max_days: number; max_active: number }
export interface GuestSettings {
  rules: Record<string, GuestRule>
  brivo_groups: Partial<Record<PassType, string>>
  expired_guest_lock: boolean
  staff_max_days: number
}

export const DEFAULT_RULES: Record<string, GuestRule> = {
  resident: { allow: true, max_days: 30, max_active: 10 },
  household: { allow: true, max_days: 30, max_active: 10 },
  vendor: { allow: false, max_days: 30, max_active: 10 },
  staff: { allow: false, max_days: 7, max_active: 5 },
  short_term: { allow: false, max_days: 7, max_active: 2 },
}
const DAY = 86_400_000
const db = () => createServiceClient()

export const guestKey = (email?: string | null, phone?: string | null) =>
  (email ?? '').trim().toLowerCase() || (phone ?? '').replace(/\D/g, '').slice(-10)

export async function getGuestSettings(siteId: string): Promise<GuestSettings> {
  const { data } = await db().from('site_guest_settings').select('*').eq('site_id', siteId).maybeSingle()
  return {
    rules: { ...DEFAULT_RULES, ...((data?.rules as Record<string, GuestRule>) ?? {}) },
    brivo_groups: (data?.brivo_groups as GuestSettings['brivo_groups']) ?? {},
    expired_guest_lock: data?.expired_guest_lock ?? true,
    staff_max_days: data?.staff_max_days ?? 366,
  }
}

export async function saveGuestSettings(siteId: string, patch: Partial<GuestSettings>, by: string): Promise<{ error?: string }> {
  const cur = await getGuestSettings(siteId)
  const rules = { ...cur.rules }
  for (const [t, r] of Object.entries(patch.rules ?? {})) {
    if (!(t in DEFAULT_RULES)) continue
    rules[t] = {
      allow: r.allow === true,
      max_days: Math.max(1, Math.min(cur.staff_max_days, Math.round(Number(r.max_days) || 1))),
      max_active: Math.max(1, Math.min(100, Math.round(Number(r.max_active) || 1))),
    }
  }
  const row = {
    site_id: siteId, rules,
    brivo_groups: { ...cur.brivo_groups, ...(patch.brivo_groups ?? {}) },
    expired_guest_lock: patch.expired_guest_lock ?? cur.expired_guest_lock,
    updated_by: by, updated_at: new Date().toISOString(),
  }
  const { error } = await db().from('site_guest_settings').upsert(row, { onConflict: 'site_id' })
  return error ? { error: /site_guest_settings/.test(error.message) ? 'Passes need migration 248.' : error.message } : {}
}

/** Mark ended passes expired; lock each expired guest (if the property uses the lock). */
export async function refreshPasses(siteId: string): Promise<void> {
  const now = new Date().toISOString()
  const { data: ended } = await db().from('guest_passes').update({ status: 'expired' })
    .eq('site_id', siteId).eq('status', 'active').lt('ends_at', now).select('id, pass_type, guest_key, first_name, last_name, ends_at')
  if (!ended?.length) return
  const s = await getGuestSettings(siteId)
  if (!s.expired_guest_lock) return
  const rows = ended.filter((p) => p.pass_type === 'guest').map((p) => ({
    site_id: siteId, guest_key: p.guest_key, guest_name: `${p.first_name} ${p.last_name}`.trim(), from_pass_id: p.id, locked_at: p.ends_at,
  }))
  if (rows.length) await db().from('guest_locks').upsert(rows, { onConflict: 'from_pass_id', ignoreDuplicates: true })
}

/** The newest lock decision for this guest: 'locked' / 'denied' block new passes, 'approved' (or none) allows. */
export async function lockState(siteId: string, key: string): Promise<{ status: 'locked' | 'denied'; id: string } | null> {
  if (!key) return null
  const { data } = await db().from('guest_locks').select('id, status').eq('site_id', siteId).eq('guest_key', key)
    .order('locked_at', { ascending: false }).limit(1).maybeSingle()
  return data && (data.status === 'locked' || data.status === 'denied') ? { status: data.status, id: data.id } : null
}

export interface NewPass {
  siteId: string
  type: PassType
  firstName: string; lastName?: string; email?: string | null; phone?: string | null
  startsAt: string; endsAt: string
  note?: string | null
  baseUrl?: string
  host: { kind: 'staff'; userId: string; name: string } |
        { kind: 'app'; userId: string; name: string; email: string; hostType: HostType; residentId: string | null; unit: string | null }
}

export async function createPass(n: NewPass): Promise<{ ok: true; id: string } | { ok: false; error: string; code?: string }> {
  const first = n.firstName.trim(), last = (n.lastName ?? '').trim()
  const email = (n.email ?? '').trim().toLowerCase() || null
  const phone = (n.phone ?? '').trim() || null
  if (!first) return { ok: false, error: 'Enter their first name.' }
  if (!email) return { ok: false, error: 'An email is needed — the pass is sent there.' }
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return { ok: false, error: 'That email doesn’t look right.' }
  const start = new Date(n.startsAt), end = new Date(n.endsAt)
  if (isNaN(+start) || isNaN(+end) || end <= start) return { ok: false, error: 'The end must be after the start.' }
  if (end.getTime() < Date.now()) return { ok: false, error: 'That pass would already be over.' }

  await refreshPasses(n.siteId)
  const s = await getGuestSettings(n.siteId)
  const days = (end.getTime() - start.getTime()) / DAY
  const key = guestKey(email, phone)

  if (n.host.kind === 'app') {
    // Hosts in the app may only send guest passes, within their user type's rules.
    if (n.type !== 'guest') return { ok: false, error: 'Only guest passes can be sent from the app.' }
    const rule = s.rules[n.host.hostType]
    if (!rule?.allow) return { ok: false, error: 'Guest passes aren’t turned on for you. Contact the office.', code: 'not_allowed' }
    if (days > rule.max_days + 0.01) return { ok: false, error: `Passes here can be up to ${rule.max_days} days.`, code: 'too_long' }
    const { count } = await db().from('guest_passes').select('id', { count: 'exact', head: true })
      .eq('site_id', n.siteId).eq('host_kind', 'app').eq('host_email', n.host.email).eq('status', 'active')
    if ((count ?? 0) >= rule.max_active) return { ok: false, error: `You can have ${rule.max_active} guest passes at a time. Cancel one first.`, code: 'too_many' }
    const lock = await lockState(n.siteId, key)
    if (lock) return { ok: false, error: lock.status === 'denied' ? 'The office has not approved a new pass for this guest.' : 'This guest needs office approval before a new pass. We’ve let the office know.', code: 'locked' }
  } else if (days > s.staff_max_days + 0.01) {
    return { ok: false, error: `Passes can be up to ${s.staff_max_days} days.` }
  }

  // Where a link pass works: guests → doors ticked for guests; short-term → every door in the app.
  if (n.type === 'guest' && !(await passDoors(n.siteId, 'guest')).length)
    return { ok: false, error: 'The office hasn’t picked which doors guests can open yet (Passes → Settings).', code: 'no_doors' }

  // Vendors and staff: the GateGuard Access app with an end date (no Brivo pass).
  let personId: string | null = null
  let accessId: string | null = null
  if (n.type === 'vendor' || n.type === 'staff') {
    const { data: site } = await db().from('sites').select('org_id').eq('id', n.siteId).maybeSingle()
    const { data: existing } = await db().from('residents').select('id').eq('site_id', n.siteId).eq('email', email).limit(1).maybeSingle()
    const person = {
      org_id: site?.org_id, site_id: n.siteId, first_name: first, last_name: last, email, phone,
      person_type: n.type, source: 'portal', active: true, invite_status: 'set_up',
      starts_on: start.toISOString().slice(0, 10), ends_on: end.toISOString().slice(0, 10), updated_at: new Date().toISOString(),
    }
    const r = existing ? await db().from('residents').update(person).eq('id', existing.id).select('id').single()
      : await db().from('residents').insert(person).select('id').single()
    personId = r.data?.id ?? null
    const clerkId = await ensureResidentLogin({ email, phone, firstName: first, lastName: last })
    const { data: acc, error: aErr } = await db().from('resident_app_access').upsert({
      site_id: n.siteId, email, first_name: first, last_name: last, active: true, ends_at: end.toISOString(),
      person_type: n.type, clerk_user_id: clerkId, updated_at: new Date().toISOString(),
    }, { onConflict: 'site_id,email' }).select('id').single()
    if (aErr || !acc) return { ok: false, error: aErr?.message ?? 'Couldn’t turn on app access.' }
    accessId = acc.id
  }

  const host = n.host
  const { data, error } = await db().from('guest_passes').insert({
    site_id: n.siteId, pass_type: n.type, host_kind: host.kind, host_name: host.name, host_user_id: host.userId,
    host_email: host.kind === 'app' ? host.email : null, host_resident_id: host.kind === 'app' ? host.residentId : null,
    host_type: host.kind === 'app' ? host.hostType : 'staff', unit_number: host.kind === 'app' ? host.unit : null,
    first_name: first, last_name: last, email, phone, guest_key: key, person_id: personId, access_id: accessId,
    starts_at: start.toISOString(), ends_at: end.toISOString(), note: n.note ?? null,
  }).select('id, token').single()
  if (error || !data) return { ok: false, error: error?.message ?? 'Couldn’t save the pass.' }

  // Deliver it: link pass by email (guests, short-term), or the app's key-ready email (vendors, staff).
  if (accessId) await sendResidentWelcome(accessId).catch(() => null)
  else await emailPass(n.siteId, data.token, { first, email, start, end, host: n.host.name, type: n.type, baseUrl: n.baseUrl }).catch(() => null)

  // A staff pass for a locked guest counts as the office approving them.
  if (host.kind === 'staff' && n.type === 'guest') {
    const lock = await lockState(n.siteId, key)
    if (lock) await decideLock(n.siteId, lock.id, 'approved', host.name, 'Office sent a new pass')
  }
  await db().from('site_events').insert({
    site_id: n.siteId, event_type: 'guest_pass', event_source: 'nexus',
    title: `${n.type === 'guest' ? 'Guest' : n.type === 'short_term' ? 'Short-term' : n.type[0].toUpperCase() + n.type.slice(1)} pass: ${first} ${last}`.trim(),
    description: `${host.name}${host.kind === 'app' ? ' (app)' : ''} sent a pass ${start.toLocaleDateString('en-US')} – ${end.toLocaleDateString('en-US')}`,
    summary: `Pass by ${host.name}`,
    metadata: { pass_id: data.id, pass_type: n.type, from: start.toISOString(), to: end.toISOString() },
  }).then(() => null, () => null)
  {
    const when = `${start.toLocaleString('en-US', { timeZone: 'America/New_York' })} – ${end.toLocaleString('en-US', { timeZone: 'America/New_York' })} ET`
    const src = host.kind === 'app' ? 'app' as const : sourceOf(host.userId)
    const rows: AccessChange[] = [{
      site_id: n.siteId, person_id: personId, email, person_name: `${first} ${last}`.trim(),
      change: accessId ? 'app_access_granted' : 'pass_issued',
      detail: accessId ? `${n.type} access in the GateGuard Access app, ${when}.` : `${n.type === 'guest' ? 'Guest' : 'Short-term'} pass link, ${when}. Sent by ${host.name}.`,
      after: { pass_id: data.id, pass_type: n.type, starts_at: start.toISOString(), ends_at: end.toISOString() },
      source: src, actor_id: host.userId, actor_name: host.name,
    }]
    if (host.kind === 'app') rows.push({
      site_id: n.siteId, person_id: host.residentId, email: host.email, person_name: host.name,
      change: 'guest_pass_sent', detail: `Sent a guest pass to ${first} ${last}`.trim() + ` (${email}), ${when}.`,
      after: { pass_id: data.id, guest_email: email, starts_at: start.toISOString(), ends_at: end.toISOString() },
      source: 'app', actor_id: host.userId, actor_name: host.name,
    })
    await logAccessChanges(rows)
  }
  return { ok: true, id: data.id }
}

export async function cancelPass(siteId: string, passId: string, by: string, onlyHostEmail?: string, byId?: string): Promise<{ ok: boolean; error?: string }> {
  let q = db().from('guest_passes').select('id, status, access_id, pass_type, first_name, last_name, email, person_id, host_kind, host_email, host_name').eq('id', passId).eq('site_id', siteId)
  if (onlyHostEmail) q = q.eq('host_email', onlyHostEmail)
  const { data: p } = await q.maybeSingle()
  if (!p) return { ok: false, error: 'Pass not found.' }
  if (p.status !== 'active') return { ok: true }
  await db().from('guest_passes').update({ status: 'cancelled', cancelled_by: by, cancelled_at: new Date().toISOString() }).eq('id', passId)
  if (p.access_id) await db().from('resident_app_access').update({ active: false, updated_at: new Date().toISOString() }).eq('id', p.access_id)
  await logAccessChanges([{
    site_id: siteId, person_id: p.person_id ?? null, email: p.email, person_name: `${p.first_name ?? ''} ${p.last_name ?? ''}`.trim(),
    change: p.access_id ? 'app_access_removed' : 'pass_cancelled',
    detail: `${p.pass_type} pass cancelled by ${by}${p.host_kind === 'app' && onlyHostEmail ? ' (in the app)' : ''}.`,
    before: { pass_id: p.id, status: 'active' }, after: { status: 'cancelled' },
    source: onlyHostEmail ? 'app' : sourceOf(byId), actor_id: byId ?? null, actor_name: by,
  }])
  return { ok: true }
}

/** A property "in the portal" (any door switched In app) no longer uses Brivo Mobile Passes — decided 2026-12-01. */
export async function usesGateGuardPasses(siteId: string): Promise<boolean> {
  if (!siteId) return false
  const { count } = await db().from('site_openings').select('id', { count: 'exact', head: true }).eq('site_id', siteId).eq('active', true).eq('in_resident_app', true)
  return (count ?? 0) > 0
}

/** Old "Visitor pass" buttons (Nexus, property portal) → a GateGuard guest pass at portal properties. */
export async function legacyVisitorPass(siteId: string, b: { firstName?: string; lastName?: string; email?: string | null; from?: string | null; to?: string | null }, host: { userId: string; name: string }, baseUrl?: string) {
  const start = b.from ? new Date(b.from) : new Date()
  const end = b.to ? new Date(b.to) : new Date(start.getTime() + DAY)
  return createPass({ siteId, type: 'guest', firstName: String(b.firstName ?? ''), lastName: String(b.lastName ?? ''), email: b.email ?? null,
    startsAt: start.toISOString(), endsAt: end.toISOString(), baseUrl, host: { kind: 'staff', userId: host.userId, name: host.name } })
}

// ── GateGuard link pass ──────────────────────────────────────────────────────

export interface PassDoor { id: string; name: string; brivo_door_id: string }

/** Doors a link pass opens: guests → openings ticked for guests; short-term → every opening in the app. */
export async function passDoors(siteId: string, type: string): Promise<PassDoor[]> {
  let q = db().from('site_openings').select('id, name, brivo_door_ids, sort').eq('site_id', siteId).eq('active', true).order('sort')
  q = type === 'short_term' ? q.eq('in_resident_app', true).contains('app_types', ['short_term']) : q.eq('guest_access', true)
  const { data } = await q
  return (data ?? []).filter((o) => Array.isArray(o.brivo_door_ids) && o.brivo_door_ids.length)
    .map((o) => ({ id: String(o.id), name: String(o.name), brivo_door_id: String(o.brivo_door_ids[0]) }))
}

/** All openings with a Brivo door, and whether guests may use each (Passes → Settings). */
export async function guestDoorChoices(siteId: string) {
  const { data } = await db().from('site_openings').select('id, name, brivo_door_ids, guest_access, in_resident_app')
    .eq('site_id', siteId).eq('active', true).order('sort').order('name')
  return (data ?? []).filter((o) => Array.isArray(o.brivo_door_ids) && o.brivo_door_ids.length)
    .map((o) => ({ id: String(o.id), name: String(o.name), guest_access: o.guest_access === true, in_app: o.in_resident_app === true }))
}

export async function setGuestDoor(siteId: string, openingId: string, on: boolean) {
  const { error } = await db().from('site_openings').update({ guest_access: on, updated_at: new Date().toISOString() }).eq('id', openingId).eq('site_id', siteId)
  return error ? { error: /guest_access/.test(error.message) ? 'Guest doors need migration 249.' : error.message } : {}
}

type PassRow = { id: string; site_id: string; pass_type: string; first_name: string; starts_at: string; ends_at: string; status: string; open_count: number; last_open_at: string | null; host_kind: string | null; host_email: string | null }

async function passByToken(token: string): Promise<PassRow | null> {
  if (!/^[a-f0-9]{64}$/.test(token)) return null
  const { data } = await db().from('guest_passes').select('id, site_id, pass_type, first_name, starts_at, ends_at, status, open_count, last_open_at, host_kind, host_email').eq('token', token).maybeSingle()
  return (data as PassRow) ?? null
}

function passState(p: PassRow): 'active' | 'not_yet' | 'ended' | 'cancelled' {
  if (p.status === 'cancelled') return 'cancelled'
  const now = Date.now()
  if (p.status === 'expired' || new Date(p.ends_at).getTime() <= now) return 'ended'
  if (new Date(p.starts_at).getTime() > now) return 'not_yet'
  return 'active'
}

/** A pass sent from the app stops when its host's access stops (moved out, lease ended, removed). */
async function hostStillHere(p: PassRow): Promise<boolean> {
  if (p.host_kind !== 'app' || !p.host_email) return true // staff-made passes don't depend on a resident
  try {
    return (await activeAccessRows([p.host_email.toLowerCase()], p.site_id)).length > 0
  } catch {
    return true // a lookup hiccup must not lock a guest out (Rule 3); the next tap checks again
  }
}

async function passStateNow(p: PassRow): Promise<ReturnType<typeof passState>> {
  const state = passState(p)
  if (state === 'cancelled' || state === 'ended') return state
  return (await hostStillHere(p)) ? state : 'ended'
}

/** What the guest's pass page shows. */
export async function passView(token: string) {
  const p = await passByToken(token)
  if (!p) return null
  const { data: site } = await db().from('sites').select('name, primary_contact_phone').eq('id', p.site_id).maybeSingle()
  const state = await passStateNow(p)
  return {
    first_name: p.first_name, property: site?.name ?? 'Your community', office_phone: site?.primary_contact_phone ?? null,
    starts_at: p.starts_at, ends_at: p.ends_at, state,
    doors: state === 'active' ? (await passDoors(p.site_id, p.pass_type)).map((d) => ({ id: d.id, name: d.name })) : [],
  }
}

/** Open one door with a link pass. Re-checks the pass, its dates and the door on every tap. */
export async function openWithPass(token: string, openingId: string): Promise<{ ok: boolean; error?: string; door?: string }> {
  const p = await passByToken(token)
  if (!p) return { ok: false, error: 'This pass isn’t valid.' }
  const state = await passStateNow(p)
  if (state !== 'active') return { ok: false, error: state === 'not_yet' ? 'This pass hasn’t started yet.' : state === 'cancelled' ? 'This pass was cancelled.' : 'This pass has ended.' }
  if (p.last_open_at && Date.now() - new Date(p.last_open_at).getTime() < 4000) return { ok: false, error: 'Just opened — give it a few seconds.' }
  const door = (await passDoors(p.site_id, p.pass_type)).find((d) => d.id === openingId)
  if (!door) return { ok: false, error: 'This pass doesn’t open that door.' }
  try {
    const { token: bt, apiKey } = await getSiteBrivoToken(p.site_id)
    await unlockBrivoDoor(bt, apiKey, door.brivo_door_id)
  } catch (e) {
    console.error('[pass open]', p.site_id, e instanceof Error ? e.message : e)
    return { ok: false, error: 'The door didn’t respond. Try again.' }
  }
  await db().from('guest_passes').update({ open_count: p.open_count + 1, last_open_at: new Date().toISOString() }).eq('id', p.id)
  await db().from('site_events').insert({
    site_id: p.site_id, event_type: 'guest_pass_open', event_source: 'nexus',
    title: `${p.first_name} opened ${door.name}`, summary: 'Guest pass', metadata: { pass_id: p.id, opening_id: door.id },
  }).then(() => null, () => null)
  return { ok: true, door: door.name }
}

async function emailPass(siteId: string, token: string, m: { first: string; email: string; start: Date; end: Date; host: string; type: string; baseUrl?: string }) {
  const { data: site } = await db().from('sites').select('name, primary_contact_phone').eq('id', siteId).maybeSingle()
  const base = m.baseUrl || process.env.NEXT_PUBLIC_APP_URL || 'https://portal.gateguard.co'
  const doors = (await passDoors(siteId, m.type)).map((d) => d.name)
  const mail = renderGuestPassEmail({
    firstName: m.first, hostName: m.host, propertyName: site?.name ?? 'your community', passUrl: `${base.replace(/\/$/, '')}/pass/${token}`,
    startsAt: m.start, endsAt: m.end, doors, kind: m.type === 'short_term' ? 'short_term' : 'guest', officePhone: site?.primary_contact_phone ?? null,
  })
  return sendEmail({ to: m.email, subject: mail.subject, html: mail.html })
}

export async function decideLock(siteId: string, lockId: string, status: 'approved' | 'denied', by: string, note?: string | null) {
  const { error } = await db().from('guest_locks').update({ status, decided_by: by, decided_at: new Date().toISOString(), note: note ?? null })
    .eq('id', lockId).eq('site_id', siteId)
  return error ? { error: error.message } : {}
}

export async function listPasses(siteId: string, opts: { hostEmail?: string; limit?: number } = {}) {
  await refreshPasses(siteId)
  let q = db().from('guest_passes')
    .select('id, pass_type, host_kind, host_name, host_type, unit_number, first_name, last_name, email, phone, starts_at, ends_at, status, cancelled_at, created_at')
    .eq('site_id', siteId).order('created_at', { ascending: false }).limit(opts.limit ?? 300)
  if (opts.hostEmail) q = q.eq('host_kind', 'app').eq('host_email', opts.hostEmail)
  return (await q).data ?? []
}

/** Guests waiting for the office to approve a re-invite (newest decision per guest is 'locked'). */
export async function listLocks(siteId: string) {
  const { data } = await db().from('guest_locks').select('id, guest_key, guest_name, status, locked_at, decided_by, decided_at, note')
    .eq('site_id', siteId).order('locked_at', { ascending: false }).limit(500)
  const latest = new Map<string, NonNullable<typeof data>[number]>()
  for (const l of data ?? []) if (!latest.has(l.guest_key)) latest.set(l.guest_key, l)
  return [...latest.values()].filter((l) => l.status !== 'approved')
}
