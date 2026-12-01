/**
 * GET /api/mobile/doors/[id]/camera?site_id=   ([id] = Opening id)
 * Resident app: a fresh JPEG from the guest entrance's camera (app refreshes ~every 2 s).
 * Same checks as opening the door: signed in, active access at the site, the opening is
 * switched "In resident app" and allowed for their user type; the camera is the one the app listed.
 * Eagle Eye (cloud preview) or Nexus Edge (Frigate latest.jpg via a 60 s pass) — whichever the camera is.
 */
import { NextRequest, NextResponse } from 'next/server'
import { appDoorCameras } from '@/lib/app-cameras'
import { appDoors, getAccessRows, getMobileCaller, personTypeAt } from '@/lib/mobile-resident'
import { eagleEyePreviewFrame, eagleEyeRecentPreviewFrame, getSiteEagleEyeAccess } from '@/lib/eagle-eye'
import { edgeImage, getSiteEdge } from '@/lib/edge'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'
export const maxDuration = 20

export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const caller = await getMobileCaller()
  if (!caller) return NextResponse.json({ error: 'Not signed in' }, { status: 401 })
  const siteId = req.nextUrl.searchParams.get('site_id') ?? ''
  const row = (await getAccessRows(caller)).find(r => r.site_id === siteId)
  if (!row) return NextResponse.json({ error: 'No access' }, { status: 403 })

  const opening = (await appDoors(siteId, await personTypeAt(row))).find(a => a.door_id === params.id)
  if (!opening) return NextResponse.json({ error: 'No camera for this door' }, { status: 404 })
  // Same camera the app listed for this door (lib/app-cameras.ts — the property portal's matching).
  const cam = (await appDoorCameras(siteId, [opening]))[opening.door_id]
  if (!cam) return NextResponse.json({ error: 'No camera is linked to this door. Link one on its Opening (Edit → Cameras).' }, { status: 404 })
  const key = cam.key
  const jpeg = (frame: Buffer) => new NextResponse(new Uint8Array(frame), { headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-store' } })

  if (key.startsWith('edge:')) {
    const conn = await getSiteEdge(siteId).catch(() => null)
    if (!conn) return NextResponse.json({ error: 'This property’s Edge box isn’t connected in Nexus.' }, { status: 502 })
    const frame = await edgeImage(conn, siteId, key.slice(5), 6000)
    return frame ? jpeg(frame) : NextResponse.json({ error: 'The Edge box didn’t send a picture (offline or slow link).' }, { status: 502 })
  }
  const deviceId = key.replace(/^een:/, '')

  try {
    const { token, baseHost } = await getSiteEagleEyeAccess(siteId)
    const frame = (await eagleEyeRecentPreviewFrame(token, baseHost, deviceId, 30)) ?? (await eagleEyePreviewFrame(token, baseHost, deviceId))
    if (!frame) return NextResponse.json({ error: 'Eagle Eye didn’t send a picture for this camera.' }, { status: 502 })
    return jpeg(frame)
  } catch (e) {
    console.error('[mobile/camera]', siteId, e instanceof Error ? e.message : e)
    return NextResponse.json({ error: `Eagle Eye: ${e instanceof Error ? e.message : 'unavailable'}` }, { status: 502 })
  }
}
