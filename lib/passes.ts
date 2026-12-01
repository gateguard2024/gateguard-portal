/**
 * Passes — Access-Levels-and-Guest-Rules.md (migration 248).
 *  - Staff (Nexus, later Manager) send passes to guests, vendors, staff and short-term renters.
 *  - Residents / household / vendors send GUEST passes from the app only if their user type is allowed,
 *    for no longer than the property's max days, and no more than max active at once.
 *  - A guest whose pass ran out is LOCKED: no host can send them a new pass until staff approve.
 *  - The pass is a Brivo Mobile Pass in the Brivo group the property picked for that kind of pass,
 *    dated from → to. Brivo emails the pass to the person — only when someone presses Send.
 * Nothing here runs on a timer; expiry is worked out when passes are listed or created.
 */
import { createServiceClient } from '@/lib/supabase'
import { assignBrivoUserToGroup, createBrivoUser, getSiteBrivoToken, resendBrivoMobilePass, revokeBrivoMobilePass } from '@/lib/brivo'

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

  const groupId = s.brivo_groups[n.type]
  if (!groupId) return { ok: false, error: `The office hasn’t picked which doors ${n.type === 'guest' ? 'guests' : n.type.replace('_', '-') + 's'} can use yet (Passes → Settings).`, code: 'no_group' }

  // Brivo: reuse this person's Brivo user from an earlier pass, else make one in the group. Then a dated Mobile Pass.
  let brivoUserId: string | null = null
  try {
    const { token, apiKey } = await getSiteBrivoToken(n.siteId)
    const { data: prev } = await db().from('guest_passes').select('brivo_user_id').eq('site_id', n.siteId).eq('guest_key', key)
      .not('brivo_user_id', 'is', null).order('created_at', { ascending: false }).limit(1).maybeSingle()
    if (prev?.brivo_user_id) {
      brivoUserId = String(prev.brivo_user_id)
      await assignBrivoUserToGroup(token, apiKey, groupId, brivoUserId).catch(() => null) // already in it = fine
    } else {
      brivoUserId = (await createBrivoUser(token, apiKey, { firstName: first, lastName: last || first, email, phone, groupId })).id
    }
    await resendBrivoMobilePass(token, apiKey, brivoUserId, email, { from: start.toISOString(), to: end.toISOString() })
  } catch (e) {
    return { ok: false, error: `Brivo didn’t accept the pass: ${e instanceof Error ? e.message : e}` }
  }

  // Staff / vendor / short-term passes are people at the property too (People list, end date).
  let personId: string | null = null
  if (n.type !== 'guest') {
    const { data: site } = await db().from('sites').select('org_id').eq('id', n.siteId).maybeSingle()
    const { data: existing } = await db().from('residents').select('id').eq('site_id', n.siteId).eq('email', email).limit(1).maybeSingle()
    const person = {
      org_id: site?.org_id, site_id: n.siteId, first_name: first, last_name: last, email, phone,
      person_type: n.type, source: 'portal', brivo_user_id: brivoUserId, active: true,
      starts_on: start.toISOString().slice(0, 10), ends_on: end.toISOString().slice(0, 10), updated_at: new Date().toISOString(),
    }
    const r = existing ? await db().from('residents').update(person).eq('id', existing.id).select('id').single()
      : await db().from('residents').insert(person).select('id').single()
    personId = r.data?.id ?? null
  }

  const host = n.host
  const { data, error } = await db().from('guest_passes').insert({
    site_id: n.siteId, pass_type: n.type, host_kind: host.kind, host_name: host.name, host_user_id: host.userId,
    host_email: host.kind === 'app' ? host.email : null, host_resident_id: host.kind === 'app' ? host.residentId : null,
    host_type: host.kind === 'app' ? host.hostType : 'staff', unit_number: host.kind === 'app' ? host.unit : null,
    first_name: first, last_name: last, email, phone, guest_key: key, person_id: personId,
    brivo_user_id: brivoUserId, brivo_group_id: groupId, starts_at: start.toISOString(), ends_at: end.toISOString(), note: n.note ?? null,
  }).select('id').single()
  if (error || !data) return { ok: false, error: error?.message ?? 'Saved in Brivo but not in Nexus.' }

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
    metadata: { pass_id: data.id, brivo_user_id: brivoUserId, pass_type: n.type, from: start.toISOString(), to: end.toISOString() },
  }).then(() => null, () => null)
  return { ok: true, id: data.id }
}

export async function cancelPass(siteId: string, passId: string, by: string, onlyHostEmail?: string): Promise<{ ok: boolean; error?: string }> {
  let q = db().from('guest_passes').select('id, brivo_user_id, status, host_email').eq('id', passId).eq('site_id', siteId)
  if (onlyHostEmail) q = q.eq('host_email', onlyHostEmail)
  const { data: p } = await q.maybeSingle()
  if (!p) return { ok: false, error: 'Pass not found.' }
  if (p.status !== 'active') return { ok: true }
  if (p.brivo_user_id) {
    try { const { token, apiKey } = await getSiteBrivoToken(siteId); await revokeBrivoMobilePass(token, apiKey, String(p.brivo_user_id)) }
    catch (e) { return { ok: false, error: `Brivo: ${e instanceof Error ? e.message : e}` } }
  }
  await db().from('guest_passes').update({ status: 'cancelled', cancelled_by: by, cancelled_at: new Date().toISOString() }).eq('id', passId)
  return { ok: true }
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
