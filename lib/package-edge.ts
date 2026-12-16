/**
 * lib/package-edge.ts — the package room's edge box (Jetson, apps/edge-agent `gg-room`) ↔ Nexus.
 * Part 14 step 5. Tables: migration 225 + 253.
 *
 * The box keeps working offline and queues everything in an outbox. Every few seconds it posts
 *   POST /api/edge/package-room/events
 *   headers  X-GG-Device: gge-00002   X-GG-Ts: <unix s>   X-GG-Sig: hex HMAC-SHA256(device key, ts + "." + body)
 *   body     { device_id, state: {...}, events: [{ seq, kind, body }] }
 * and gets back { accepted_seq, commands: [...] }. Commands (unlock, service, sections) ride back on
 * that reply, so the box never accepts inbound connections.
 *
 * Event kinds from the box (ggroom/room.py): session, package, issue, section_assigned, service,
 * door_scan_refused. Ids are the box's UUIDs → every write is an idempotent upsert, so a resend is
 * harmless. A bad event is logged and skipped; it never blocks the queue.
 */
import crypto from 'crypto'
import { encryptJson, decryptJson } from '@/lib/crypto-creds'
import { db, addEvent, type Any } from '@/lib/packages'

export const MAX_SKEW_S = 300

// ── Device key ───────────────────────────────────────────────────────────────
export function newDeviceKey(): string {
  return crypto.randomBytes(32).toString('base64url')
}
export function sealKey(key: string): string { return encryptJson({ key }) }
export function openKey(blob: string | null | undefined): string | null {
  if (!blob) return null
  try { return decryptJson<{ key: string }>(blob).key || null } catch { return null }
}

export function sign(key: string, ts: string, body: string): string {
  return crypto.createHmac('sha256', key).update(`${ts}.${body}`).digest('hex')
}

/** Constant-time check of the box's signature + clock window. */
export function verify(key: string, ts: string | null, sig: string | null, body: string, nowS = Date.now() / 1000):
  { ok: true } | { ok: false; why: string } {
  if (!ts || !sig) return { ok: false, why: 'missing signature' }
  const t = Number(ts)
  if (!Number.isFinite(t) || Math.abs(nowS - t) > MAX_SKEW_S) return { ok: false, why: 'clock skew' }
  const want = Buffer.from(sign(key, ts, body), 'hex')
  let got: Buffer
  try { got = Buffer.from(sig, 'hex') } catch { return { ok: false, why: 'bad signature' } }
  if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return { ok: false, why: 'bad signature' }
  return { ok: true }
}

// ── Mapping (pure) ───────────────────────────────────────────────────────────
const SESSION_KINDS = ['delivery', 'pickup', 'service', 'staff', 'unknown']
const ISSUE_KINDS = ['no_owner', 'wrong_pickup', 'dumped', 'unlogged', 'door_propped', 'tailgate', 'lingering', 'aging',
  'abandoned', 'room_health', 'key_used', 'damaged', 'other']
const PKG_STATUS = ['received', 'unsorted', 'notified', 'picked_up', 'staff_hold', 'flagged', 'returned', 'abandoned']
const isUuid = (s: unknown) => typeof s === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s)
const str = (v: unknown, n = 200) => (v == null ? null : String(v).slice(0, n))

export function sessionRow(room: Any, b: Any): Any | null {
  if (!isUuid(b.id) || !b.started_at) return null
  return {
    id: b.id, room_id: room.id, site_id: room.site_id,
    kind: SESSION_KINDS.includes(b.kind) ? b.kind : 'unknown',
    entry_method: str(b.entry_method, 40), carrier: str(b.carrier, 40), actor_name: str(b.actor, 120),
    started_at: b.started_at, ended_at: b.ended_at ?? null,
    boxes_scanned: Math.max(0, Number(b.boxes_scanned) || 0),
    boxes_seen: b.boxes_seen == null ? null : Math.max(0, Number(b.boxes_seen) || 0),
    source: 'edge', metadata: typeof b.meta === 'object' && b.meta ? b.meta : {},
  }
}

/** New box (has tracking + session) → insert row; otherwise → patch for an existing row. */
export function packageWrite(room: Any, b: Any, sectionId: (name: string | null) => string | null):
  { insert?: Any; patch?: Any; id: string } | null {
  if (!isUuid(b.id)) return null
  const status = PKG_STATUS.includes(b.status) ? b.status : undefined
  const section = 'section' in b ? sectionId(b.section ?? null) : undefined
  if (b.tracking && isUuid(b.session_id)) {
    return {
      id: b.id,
      insert: {
        id: b.id, room_id: room.id, site_id: room.site_id, session_id: b.session_id,
        tracking: str(b.tracking, 60), carrier: str(b.carrier, 40), section_id: section ?? null,
        status: status ?? 'received', received_at: b.received_at ?? new Date().toISOString(), source: 'edge',
        logged_by: 'edge',
      },
    }
  }
  const patch: Any = {}
  if (status) patch.status = status
  if (section !== undefined) patch.section_id = section
  return Object.keys(patch).length ? { id: b.id, patch } : null
}

export function issueRow(room: Any, b: Any): Any | null {
  if (!isUuid(b.id) || !b.title) return null
  return {
    id: b.id, room_id: room.id, site_id: room.site_id, session_id: isUuid(b.session_id) ? b.session_id : null,
    kind: ISSUE_KINDS.includes(b.kind) ? b.kind : 'other',
    severity: ['info', 'warn', 'alert'].includes(b.severity) ? b.severity : 'warn',
    title: str(b.title, 160), detail: str(b.detail, 1000), source: 'edge', created_at: b.created_at ?? new Date().toISOString(),
  }
}

/** Nexus command row → what the box's ggroom/main.py `commands()` expects. */
export function commandForBox(c: Any): Any {
  const p = (c.payload ?? {}) as Any
  if (c.type === 'unlock') return { id: c.id, type: 'unlock', why: p.why ?? 'app', actor: p.actor ?? null }
  if (c.type === 'service') return { id: c.id, type: 'service', minutes: Number(p.minutes) || 15, by: p.by ?? '' }
  if (c.type === 'service_off') return { id: c.id, type: 'service_off', by: p.by ?? '' }
  return { id: c.id, type: 'sections', names: Array.isArray(p.names) ? p.names : [] }
}

// ── Database ─────────────────────────────────────────────────────────────────
export async function roomForDevice(deviceId: string): Promise<Any | null> {
  const { data } = await db().from('package_rooms').select('*').eq('edge_device_id', deviceId).maybeSingle()
  return data ?? null
}

export async function queueCommand(roomId: string, type: 'unlock' | 'service' | 'service_off' | 'sections',
  payload: Any, by: string, ttlSeconds = 120): Promise<void> {
  await db().from('package_room_commands').insert({
    room_id: roomId, type, payload, created_by: by, expires_at: new Date(Date.now() + ttlSeconds * 1000).toISOString(),
  })
}

export type BatchResult = { accepted_seq: number; applied: number; skipped: { seq: number; kind: string; why: string }[]; commands: Any[] }

export async function applyBatch(room: Any, payload: Any): Promise<BatchResult> {
  const sb = db()
  const events: Any[] = Array.isArray(payload?.events) ? payload.events : []
  const skipped: BatchResult['skipped'] = []
  let applied = 0
  let maxSeq = 0

  const { data: secs } = await sb.from('package_sections').select('id, name, kind').eq('room_id', room.id)
  const byName = new Map<string, string>((secs ?? []).map((s: Any) => [String(s.name).toLowerCase(), s.id as string]))
  const sectionId = (name: string | null) => (name ? byName.get(name.toLowerCase()) ?? null : null)

  for (const e of events) {
    const seq = Number(e?.seq) || 0
    maxSeq = Math.max(maxSeq, seq)
    const b = (e?.body ?? {}) as Any
    const kind = String(e?.kind ?? '')
    const skip = (why: string) => skipped.push({ seq, kind, why })
    try {
      if (kind === 'session') {
        const row = sessionRow(room, b)
        if (!row) { skip('bad session'); continue }
        const { error } = await sb.from('package_sessions').upsert(row, { onConflict: 'id' })
        if (error) { skip(error.message); continue }
      } else if (kind === 'package') {
        const w = packageWrite(room, b, sectionId)
        if (!w) { skip('bad package'); continue }
        if (w.insert) {
          const { data: had } = await sb.from('packages').select('id').eq('id', w.id).maybeSingle()
          if (had) {
            const { id: _id, room_id: _r, site_id: _s, ...rest } = w.insert
            void _id; void _r; void _s
            await sb.from('packages').update({ ...rest, updated_at: new Date().toISOString() }).eq('id', w.id).eq('room_id', room.id)
          } else {
            const { error } = await sb.from('packages').insert(w.insert)
            if (error) {
              // Same tracking already waiting (e.g. logged at the office): keep theirs, note the box's scan.
              if (/duplicate|unique/i.test(error.message)) {
                await addEvent(room.id, null, 'note', 'edge', { text: `Box scanned ${w.insert.tracking} again — already waiting.` })
              } else { skip(error.message); continue }
            } else {
              await addEvent(room.id, w.id, 'received', w.insert.carrier ?? 'driver',
                { via: 'edge', scanned_inside: !!b.scanned_inside, section_id: w.insert.section_id })
            }
          }
        } else if (w.patch) {
          await sb.from('packages').update({ ...w.patch, updated_at: new Date().toISOString() }).eq('id', w.id).eq('room_id', room.id)
          if ('section_id' in w.patch) await addEvent(room.id, w.id, 'moved', 'edge', { section_id: w.patch.section_id, status: w.patch.status })
        }
      } else if (kind === 'issue') {
        const row = issueRow(room, b)
        if (!row) { skip('bad issue'); continue }
        const { error } = await sb.from('package_exceptions').upsert(row, { onConflict: 'id', ignoreDuplicates: true })
        if (error) { skip(error.message); continue }
      } else if (kind === 'section_assigned') {
        if (b.name && b.date) await sb.from('package_sections').update({ assigned_date: b.date })
          .eq('room_id', room.id).ilike('name', String(b.name))
      } else if (kind === 'service') {
        await addEvent(room.id, null, b.until ? 'service_on' : 'service_off', str(b.by) || 'edge', { via: 'edge', until: b.until ?? null })
      } else if (kind === 'door_scan_refused') {
        await addEvent(room.id, null, 'door_scan_refused', 'edge', { raw: str(b.raw, 120), at: b.at ?? null })
      } else {
        skip('unknown kind'); continue
      }
      applied++
    } catch (err) {
      skip(err instanceof Error ? err.message : String(err))
    }
  }

  // Health + check-in time (the Packages tab shows "box online" from this).
  await sb.from('package_rooms').update({
    health: { ...(typeof payload?.state === 'object' ? payload.state : {}), skipped: skipped.length ? skipped.slice(-5) : undefined },
    last_seen_at: new Date().toISOString(),
    last_seq: Math.max(Number(room.last_seq) || 0, maxSeq),
  }).eq('id', room.id)

  // Hand out queued commands once; drop stale ones (an unlock 2 minutes late is worse than none).
  const nowIso = new Date().toISOString()
  await sb.from('package_room_commands').update({ status: 'expired' }).eq('room_id', room.id).eq('status', 'queued').lt('expires_at', nowIso)
  const { data: cmds } = await sb.from('package_room_commands').select('id, type, payload')
    .eq('room_id', room.id).eq('status', 'queued').order('created_at').limit(20)
  const commands = (cmds ?? []).map(commandForBox)
  if (commands.length) {
    await sb.from('package_room_commands').update({ status: 'sent', sent_at: nowIso }).in('id', commands.map(c => c.id))
  }
  return { accepted_seq: maxSeq, applied, skipped, commands }
}
