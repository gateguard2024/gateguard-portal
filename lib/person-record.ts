/**
 * lib/person-record.ts — one person's full access record at one property (Dec 21 2026).
 *
 * Built for disputes and court ("the property revoked my access"): everything the Brivo user page
 * shows (status, groups, credentials with their effective dates, recent activity), plus what Nexus
 * adds — GateGuard Access app keys, every app / pass open, guest passes they sent, and the permanent
 * log of every access change (who, when, from where). Each door event carries a camera link when a
 * camera watches that door (recordings exist only as long as the camera system keeps them).
 *
 * Read-only. Used by GET …/people?view=record&id=… (staff portal and property portal).
 */
import { createServiceClient } from '@/lib/supabase'
import { getBrivoUser, getBrivoUserCredentialSummary, getBrivoUserGroups, getSiteBrivoToken } from '@/lib/brivo'
import { activeAccessRows, appDoors, siteDoors } from '@/lib/mobile-resident'
import { appDoorCameras, siteCameras } from '@/lib/app-cameras'
import { nameMatch, type LinkCam } from '@/lib/door-cameras'

const DAY = 864e5
export const RECORD_MAX_DAYS = 760 // brivo_events keeps 25 months (lib/brivo-events-store.ts)

export interface RecordEvent {
  at: string
  source: 'brivo' | 'app' | 'pass'
  door: string | null
  what: string            // "Valid access", "Opened from the app", "Access denied"…
  how: string | null      // "Brivo Mobile Key", "Card 12345", "GateGuard Access app", "Guest pass link"
  ok: boolean | null      // true = let in, false = refused, null = not an access attempt
  video: { camera_id: string; camera: string; ts: string } | null
}

export interface PersonRecord {
  generated_at: string
  range: { from: string; to: string; days: number }
  property: { id: string; name: string; address: string | null }
  person: {
    id: string; name: string; email: string | null; phone: string | null; unit: string | null
    type: string; source: string; active: boolean; starts_on: string | null; ends_on: string | null
    first_seen_at: string | null; last_synced_at: string | null; brivo_user_id: string | null; invite_status: string | null
  }
  status: { app_access_now: boolean; brivo_active: boolean | null; summary: string }
  app: { active: boolean; person_type: string | null; created_at: string | null; updated_at: string | null; ends_at: string | null; signed_in_app: boolean }[]
  brivo: {
    ok: boolean; error?: string
    suspended?: boolean | null; created?: string | null; updated?: string | null
    groups: string[]
    credentials: { label: string; reference: string | null; active: boolean; from: string | null; to: string | null; is_mobile: boolean }[]
  }
  activity: RecordEvent[]
  activity_note: string
  changes: { at: string; change: string; detail: string | null; source: string; by: string | null }[]
  passes_sent: { at: string; guest: string; from: string; to: string; status: string }[]
  totals: { entries: number; denied: number; first: string | null; last: string | null }
}

const db = () => createServiceClient()
const fullName = (p: { first_name?: string | null; last_name?: string | null }) => `${p.first_name ?? ''} ${p.last_name ?? ''}`.trim()
const DENIED = /denied|invalid|not allowed|refused|unauthori|rejected|outside|expired|suspended|unknown/i
const GRANTED = /valid|granted|unlock|opened|access$/i

function brivoOk(action: string): boolean | null {
  if (DENIED.test(action)) return false
  if (GRANTED.test(action)) return true
  return null
}

/** Door name → the camera that watches it (the app's choice first, then the property portal's name matching). */
async function doorCameraFinder(siteId: string): Promise<(door: string | null) => LinkCam | null> {
  const cameras = await siteCameras(siteId).catch(() => [] as LinkCam[])
  if (!cameras.length) return () => null
  const byName = new Map<string, LinkCam>()
  try {
    const [openings, brivo] = await Promise.all([appDoors(siteId), siteDoors(siteId).catch(() => null)])
    const cams = await appDoorCameras(siteId, openings)
    const brivoName = new Map((brivo?.doors ?? []).map((d) => [String(d.id), d.name]))
    for (const o of openings) {
      const cam = cams[o.door_id]
      if (!cam) continue
      byName.set(o.door_name.toLowerCase(), cam)
      const bn = o.brivo_door_id ? brivoName.get(String(o.brivo_door_id)) : null
      if (bn) byName.set(bn.toLowerCase(), cam)
    }
  } catch { /* fall back to name matching */ }
  return (door) => {
    if (!door) return null
    return byName.get(door.toLowerCase()) ?? nameMatch(door, cameras)
  }
}

export async function personRecord(siteId: string, personId: string, opts: { days?: number; to?: string } = {}): Promise<PersonRecord | null> {
  const days = Math.max(1, Math.min(RECORD_MAX_DAYS, Math.round(opts.days ?? 90)))
  const toMs = opts.to && !Number.isNaN(Date.parse(opts.to)) ? Math.min(Date.now(), Date.parse(opts.to)) : Date.now()
  const fromMs = toMs - days * DAY
  const fromIso = new Date(fromMs).toISOString(), toIso = new Date(toMs).toISOString()

  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
  if (!UUID.test(siteId) || !UUID.test(personId)) throw new Error(`Bad ids (property "${siteId}", person "${personId}").`)
  const { data: p, error: pErr } = await db().from('residents')
    .select('id, first_name, last_name, email, phone, unit_number, person_type, source, active, starts_on, ends_on, first_seen_at, last_synced_at, brivo_user_id, invite_status')
    .eq('site_id', siteId).eq('id', personId).maybeSingle()
  if (pErr) throw new Error(`Couldn’t read this person (${pErr.message}).`)
  if (!p) return null
  const email = p.email ? String(p.email).toLowerCase() : null
  const brivoId = p.brivo_user_id ? String(p.brivo_user_id) : null
  const name = fullName(p)

  const { data: site } = await db().from('sites').select('id, name, address, city, state').eq('id', siteId).maybeSingle()

  // ── Brivo, live: the same facts as Brivo's own user page ─────────────────────
  const brivo: PersonRecord['brivo'] = { ok: false, groups: [], credentials: [] }
  if (brivoId) {
    try {
      const { token, apiKey } = await getSiteBrivoToken(siteId)
      const [u, groups, creds] = await Promise.all([
        getBrivoUser(token, apiKey, brivoId),
        getBrivoUserGroups(token, apiKey, brivoId).catch(() => []),
        getBrivoUserCredentialSummary(token, apiKey, brivoId).catch(() => []),
      ])
      brivo.ok = true
      brivo.suspended = u?.suspended === true
      brivo.created = u?.created ?? null
      brivo.updated = u?.updated ?? u?.lastModified ?? null
      brivo.groups = groups.map((g) => g.name).sort()
      brivo.credentials = creds.map((c) => ({ label: c.label, reference: c.reference ?? null, active: c.active, from: c.effectiveFrom, to: c.effectiveTo, is_mobile: c.isPass }))
    } catch (e) {
      brivo.error = e instanceof Error ? e.message : 'Brivo unavailable'
    }
  } else {
    brivo.error = 'Not linked to a Brivo user.'
  }

  // ── GateGuard Access app keys ─────────────────────────────────────────────────
  const { data: acc } = email
    ? await db().from('resident_app_access').select('id, active, person_type, created_at, updated_at, ends_at, clerk_user_id').eq('site_id', siteId).eq('email', email)
    : { data: [] as never[] }
  const accRows = (acc ?? []) as { id: string; active: boolean; person_type: string | null; created_at: string | null; updated_at: string | null; ends_at: string | null; clerk_user_id: string | null }[]
  const appNow = email ? (await activeAccessRows([email], siteId).catch(() => [])).length > 0 : false

  // ── Activity ──────────────────────────────────────────────────────────────────
  const camFor = await doorCameraFinder(siteId).catch(() => () => null)
  const video = (door: string | null, at: string) => {
    const c = camFor(door)
    return c && c.provider === 'een' ? { camera_id: c.id, camera: c.name, ts: new Date(Date.parse(at) - 10_000).toISOString() } : null
  }
  const activity: RecordEvent[] = []

  // Brivo door events, by Brivo user id (migration 254); older rows by name.
  type Ev = { brivo_event_id: string; occurred_at: string; action: string | null; door: string | null; credential?: string | null }
  const seen = new Set<string>()
  const addBrivo = (rows: Ev[]) => {
    for (const e of rows) {
      if (seen.has(e.brivo_event_id)) continue
      seen.add(e.brivo_event_id)
      const action = e.action ?? 'Access event'
      activity.push({ at: e.occurred_at, source: 'brivo', door: e.door, what: action, how: e.credential ? `Credential ${e.credential}` : 'Brivo credential', ok: brivoOk(action), video: video(e.door, e.occurred_at) })
    }
  }
  if (brivoId) {
    const r = await db().from('brivo_events').select('brivo_event_id, occurred_at, action, door, credential')
      .eq('site_id', siteId).eq('actor_id', brivoId).gte('occurred_at', fromIso).lte('occurred_at', toIso).order('occurred_at', { ascending: false }).limit(5000)
    if (!r.error) addBrivo((r.data ?? []) as Ev[])
  }
  if (name.length > 2) {
    // Events saved before migration 254 carry only a name. Match those by name (exact, any case);
    // events with a Brivo id belong to whoever that id is, so a same-name neighbour never mixes in.
    const byName = () => db().from('brivo_events').select('brivo_event_id, occurred_at, action, door')
      .eq('site_id', siteId).ilike('actor', name.replace(/[%_\\]/g, '\\$&')).gte('occurred_at', fromIso).lte('occurred_at', toIso).order('occurred_at', { ascending: false }).limit(5000)
    let r = await byName().is('actor_id', null)
    if (r.error && /actor_id/.test(r.error.message)) r = await byName() // 254 not run yet
    if (!r.error) addBrivo((r.data ?? []) as Ev[])
  }

  // App opens (every attempt: opened / denied / error).
  const accIds = accRows.map((a) => a.id)
  const clerkIds = Array.from(new Set(accRows.map((a) => a.clerk_user_id).filter(Boolean))) as string[]
  if (accIds.length || clerkIds.length) {
    let q = db().from('resident_door_opens').select('id, door_name, result, detail, created_at').eq('site_id', siteId)
      .gte('created_at', fromIso).lte('created_at', toIso).order('created_at', { ascending: false }).limit(5000)
    q = accIds.length && clerkIds.length ? q.or(`access_id.in.(${accIds.join(',')}),clerk_user_id.in.(${clerkIds.map((c) => `"${c}"`).join(',')})`)
      : accIds.length ? q.in('access_id', accIds) : q.in('clerk_user_id', clerkIds)
    const { data } = await q
    for (const o of data ?? []) {
      activity.push({
        at: o.created_at, source: 'app', door: o.door_name,
        what: o.result === 'opened' ? 'Opened from the app' : o.result === 'denied' ? `Refused in the app${o.detail ? ` — ${o.detail}` : ''}` : `App open failed${o.detail ? ` — ${o.detail}` : ''}`,
        how: 'GateGuard Access app', ok: o.result === 'opened' ? true : o.result === 'denied' ? false : null, video: video(o.door_name, o.created_at),
      })
    }
  }

  // Opens with a guest pass this person RECEIVED (their email on the pass).
  if (email) {
    const { data: got } = await db().from('guest_passes').select('id').eq('site_id', siteId).eq('email', email)
    const ids = (got ?? []).map((g) => g.id)
    if (ids.length) {
      const { data: ev } = await db().from('site_events').select('created_at, title, metadata').eq('site_id', siteId).eq('event_type', 'guest_pass_open')
        .in('metadata->>pass_id', ids).gte('created_at', fromIso).lte('created_at', toIso).order('created_at', { ascending: false }).limit(2000)
      for (const e of ev ?? []) {
        const door = String(e.title ?? '').replace(/^.* opened /, '') || null
        activity.push({ at: e.created_at, source: 'pass', door, what: 'Opened with a guest pass', how: 'Guest pass link', ok: true, video: video(door, e.created_at) })
      }
    }
  }
  activity.sort((a, b) => Date.parse(b.at) - Date.parse(a.at))

  // ── Access changes (permanent log, migration 254) ─────────────────────────────
  const ors = [`person_id.eq.${p.id}`]
  if (email) ors.push(`email.eq.${email}`)
  if (brivoId) ors.push(`brivo_user_id.eq.${brivoId}`)
  const ch = await db().from('access_changes').select('created_at, change, detail, source, actor_name')
    .eq('site_id', siteId).or(ors.join(',')).order('created_at', { ascending: false }).limit(1000)
  const changes = (ch.error ? [] : ch.data ?? []).map((c) => ({ at: c.created_at, change: c.change, detail: c.detail, source: c.source, by: c.actor_name }))

  // ── Guest passes they sent from the app ───────────────────────────────────────
  const passes_sent = email
    ? ((await db().from('guest_passes').select('created_at, first_name, last_name, starts_at, ends_at, status').eq('site_id', siteId).eq('host_kind', 'app').eq('host_email', email)
        .gte('created_at', fromIso).order('created_at', { ascending: false }).limit(500)).data ?? [])
        .map((g) => ({ at: g.created_at, guest: fullName(g), from: g.starts_at, to: g.ends_at, status: g.status }))
    : []

  // ── Coverage note: how far back stored Brivo events go for this property ─────
  const { data: sync } = await db().from('brivo_event_sync').select('backfilled_from, synced_through').eq('site_id', siteId).maybeSingle()
  const since = sync?.backfilled_from ? Date.parse(sync.backfilled_from) : null
  const activity_note = since && since > fromMs
    ? `Brivo door events are on file from ${new Date(since).toLocaleDateString('en-US', { timeZone: 'America/New_York' })}. For earlier dates, use Brivo's own activity report.`
    : 'Brivo door events for the whole period are on file.'

  const entries = activity.filter((a) => a.ok === true)
  const brivoActive = brivo.ok ? !brivo.suspended && brivo.credentials.some((c) => c.active) : null
  const summary = [
    brivo.ok ? (brivo.suspended ? 'Suspended in Brivo.' : brivoActive ? `Active in Brivo (${brivo.credentials.filter((c) => c.active).length} active credential(s), ${brivo.groups.length} group(s)).` : 'In Brivo with no active credential.') : null,
    accRows.length ? (appNow ? 'GateGuard Access app key: on.' : 'GateGuard Access app key: off.') : null,
    p.active ? null : 'Marked as no longer at the property.',
  ].filter(Boolean).join(' ') || 'No access on file.'

  return {
    generated_at: new Date().toISOString(),
    range: { from: fromIso, to: toIso, days },
    property: { id: siteId, name: site?.name ?? 'Property', address: [site?.address, site?.city, site?.state].filter(Boolean).join(', ') || null },
    person: {
      id: p.id, name: name || '(no name)', email, phone: p.phone ?? null, unit: p.unit_number ?? null, type: p.person_type, source: p.source,
      active: p.active, starts_on: p.starts_on ?? null, ends_on: p.ends_on ?? null, first_seen_at: p.first_seen_at ?? null, last_synced_at: p.last_synced_at ?? null,
      brivo_user_id: brivoId, invite_status: p.invite_status ?? null,
    },
    status: { app_access_now: appNow, brivo_active: brivoActive, summary },
    app: accRows.map((a) => ({ active: a.active, person_type: a.person_type, created_at: a.created_at, updated_at: a.updated_at, ends_at: a.ends_at, signed_in_app: !!a.clerk_user_id })),
    brivo,
    activity,
    activity_note,
    changes,
    passes_sent,
    totals: { entries: entries.length, denied: activity.filter((a) => a.ok === false).length, first: entries.at(-1)?.at ?? null, last: entries[0]?.at ?? null },
  }
}
