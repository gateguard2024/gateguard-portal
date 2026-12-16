/**
 * POST /api/edge/package-room/events — the package room box (Jetson `gg-room`) checks in here.
 * No Clerk login: the room's device key is the credential (HMAC over ts + body, ±5 min).
 * Headers: X-GG-Device, X-GG-Ts, X-GG-Sig. Body: { device_id, state, events: [{ seq, kind, body }] }.
 * Reply: { accepted_seq, commands }. Logic: lib/package-edge.ts. Tables: migrations 225 + 253.
 */
import { NextRequest, NextResponse } from 'next/server'
import { roomForDevice, openKey, verify, applyBatch } from '@/lib/package-edge'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

const deny = (why: string, status = 401) => NextResponse.json({ error: why }, { status })

export async function POST(req: NextRequest) {
  const device = (req.headers.get('x-gg-device') ?? '').trim()
  if (!/^gge-\d{5}$/.test(device)) return deny('unknown device')
  const body = await req.text()
  if (body.length > 1_000_000) return deny('too large', 413)

  const room = await roomForDevice(device)
  const key = openKey(room?.device_key_enc)
  // Same answer for "no such room" and "no key yet", so the endpoint doesn't reveal which boxes exist.
  if (!room || !key) return deny('not set up — create the room in Nexus and set this device + key')

  const v = verify(key, req.headers.get('x-gg-ts'), req.headers.get('x-gg-sig'), body)
  if (!v.ok) return deny(v.why)

  let payload: unknown
  try { payload = JSON.parse(body) } catch { return deny('bad json', 400) }

  const r = await applyBatch(room, payload as Record<string, unknown>)
  return NextResponse.json(r)
}
