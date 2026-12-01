/**
 * GET /api/mobile/doors/[id]/camera?site_id=   ([id] = Opening id)
 * Resident app: a fresh JPEG from the guest entrance's camera (app refreshes ~every 2 s).
 * Same checks as opening the door: signed in, active access at the site, the opening is
 * switched "In resident app" and allowed for their user type; the camera is the one the app listed.
 * Eagle Eye (cloud preview) or Nexus Edge (Frigate latest.jpg via a 60 s pass) — whichever the camera is.
 */
import { NextRequest, NextResponse } from 'next/server'
import { appDoorList, cameraFrame } from '@/lib/app-cameras'
import { getAccessRows, getMobileCaller, personTypeAt } from '@/lib/mobile-resident'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'
export const maxDuration = 20

export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const caller = await getMobileCaller()
  if (!caller) return NextResponse.json({ error: 'Not signed in' }, { status: 401 })
  const siteId = req.nextUrl.searchParams.get('site_id') ?? ''
  const row = (await getAccessRows(caller)).find(r => r.site_id === siteId)
  if (!row) return NextResponse.json({ error: 'No access' }, { status: 403 })

  // The same door + camera the app listed (lib/app-cameras.ts — the property portal's matching).
  const door = (await appDoorList(siteId, await personTypeAt(row))).doors.find(d => d.id === params.id)
  if (!door) return NextResponse.json({ error: 'That door isn’t in your app.' }, { status: 404 })
  if (!door.camera) return NextResponse.json({ error: 'No camera is linked to this door.' }, { status: 404 })
  const r = await cameraFrame(siteId, door.camera.key)
  if ('error' in r) {
    console.error('[mobile/camera]', siteId, door.camera.key, r.error)
    return NextResponse.json({ error: r.error }, { status: 502 })
  }
  return new NextResponse(new Uint8Array(r.frame), { headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-store' } })
}
