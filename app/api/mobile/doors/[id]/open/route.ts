/**
 * POST /api/mobile/doors/[id]/open   body: { site_id }     ([id] = the Opening id)
 * Resident app "Open" button. Re-checks everything on every tap: signed in, active access
 * row for that site, the Opening switched "In resident app" at that site (migration 245),
 * not suspended in Brivo, its Brivo door still exists. Then Brivo /activate.
 * Every attempt is written to resident_door_opens.
 */
import { NextRequest, NextResponse } from 'next/server'
import { unlockBrivoDoor } from '@/lib/brivo'
import { appDoors, brivoStatus, db, getAccessRows, getMobileCaller, logOpen, siteDoors, personTypeAt } from '@/lib/mobile-resident'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const caller = await getMobileCaller()
  if (!caller) return NextResponse.json({ error: 'Not signed in' }, { status: 401 })

  const body = await req.json().catch(() => ({}))
  const siteId = typeof body?.site_id === 'string' ? body.site_id : ''
  const doorId = params.id
  if (!siteId || !doorId) return NextResponse.json({ error: 'site_id and door id are required' }, { status: 400 })

  const row = (await getAccessRows(caller)).find(r => r.site_id === siteId)
  if (!row) {
    await logOpen({ site_id: siteId, clerk_user_id: caller.userId, door_id: doorId, result: 'denied', detail: 'no active access' }).catch(() => {})
    return NextResponse.json({ error: 'Your access is not active. Please contact the leasing office.' }, { status: 403 })
  }

  // Too many taps (12 a minute) = slow down. Stops a stuck button or a script hammering the gate.
  const { count: recent } = await db().from('resident_door_opens').select('id', { count: 'exact', head: true })
    .eq('clerk_user_id', caller.userId).gte('created_at', new Date(Date.now() - 60_000).toISOString())
  if ((recent ?? 0) >= 12) return NextResponse.json({ error: 'Too many tries — wait a minute and try again.' }, { status: 429 })

  // Only doors the property switched on for the app — never the office or staff-only doors.
  const allowed = (await appDoors(siteId, await personTypeAt(row))).find(a => String(a.door_id) === String(doorId))
  if (!allowed) {
    await logOpen({ site_id: siteId, access_id: row.id, clerk_user_id: caller.userId, door_id: doorId, result: 'denied', detail: 'door not enabled for the app' })
    return NextResponse.json({ error: 'That door isn’t available in the app.' }, { status: 403 })
  }
  const brivoDoorId = allowed.brivo_door_id
  if (!brivoDoorId) {
    return NextResponse.json({ error: 'This door can’t be opened from the app yet.' }, { status: 501 })
  }

  try {
    const { brivo, doors } = await siteDoors(siteId)
    const door = doors.find(d => String(d.id) === brivoDoorId)
    if (!door) {
      await logOpen({ site_id: siteId, access_id: row.id, clerk_user_id: caller.userId, door_id: doorId, result: 'denied', detail: 'door not at this site' })
      return NextResponse.json({ error: 'That door is not part of your property.' }, { status: 403 })
    }
    if ((await brivoStatus(row, brivo)) === 'paused') {
      await logOpen({ site_id: siteId, access_id: row.id, clerk_user_id: caller.userId, door_id: doorId, door_name: door.name, result: 'denied', detail: 'suspended in Brivo' })
      return NextResponse.json({ error: 'Your access is paused. Please contact the leasing office.' }, { status: 403 })
    }

    await unlockBrivoDoor(brivo.token, brivo.apiKey, brivoDoorId)
    await logOpen({ site_id: siteId, access_id: row.id, clerk_user_id: caller.userId, door_id: brivoDoorId, door_name: allowed.door_name, result: 'opened' })
    return NextResponse.json({ ok: true, door: allowed.door_name })
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    console.error('[mobile/open]', siteId, doorId, msg)
    await logOpen({ site_id: siteId, access_id: row.id, clerk_user_id: caller.userId, door_id: doorId, result: 'error', detail: msg.slice(0, 500) })
    return NextResponse.json({ error: 'The door did not respond. Please try again.' }, { status: 502 })
  }
}
