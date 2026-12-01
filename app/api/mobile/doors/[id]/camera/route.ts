/**
 * GET /api/mobile/doors/[id]/camera?site_id=   ([id] = Opening id)
 * Resident app: a fresh JPEG from the guest entrance's camera (app refreshes ~every 2 s).
 * Same checks as opening the door: signed in, active access at the site, the opening is
 * switched "In resident app" AND is a guest entrance (video only there — decided 2026-11-16).
 * Eagle Eye today (same picture as the property portal). Nexus Edge live video: next.
 */
import { NextRequest, NextResponse } from 'next/server'
import { appDoors, db, getAccessRows, getMobileCaller } from '@/lib/mobile-resident'
import { eagleEyePreviewFrame, eagleEyeRecentPreviewFrame, getSiteEagleEyeAccess } from '@/lib/eagle-eye'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'
export const maxDuration = 20

export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const caller = await getMobileCaller()
  if (!caller) return NextResponse.json({ error: 'Not signed in' }, { status: 401 })
  const siteId = req.nextUrl.searchParams.get('site_id') ?? ''
  const row = (await getAccessRows(caller)).find(r => r.site_id === siteId)
  if (!row) return NextResponse.json({ error: 'No access' }, { status: 403 })

  const opening = (await appDoors(siteId)).find(a => a.door_id === params.id)
  if (!opening || !opening.guest_entrance) return NextResponse.json({ error: 'No camera for this door' }, { status: 404 })

  let key: string | null = opening.camera_ids[0] ?? null
  if (!key && opening.brivo_door_id) {
    const { data } = await db().from('door_cameras').select('camera_id').eq('site_id', siteId).eq('door_id', opening.brivo_door_id).maybeSingle()
    key = data?.camera_id ? String(data.camera_id) : null
  }
  if (!key) return NextResponse.json({ error: 'No camera linked' }, { status: 404 })
  if (key.startsWith('edge:')) return NextResponse.json({ error: 'Live video from this camera is coming soon' }, { status: 501 })
  const deviceId = key.replace(/^een:/, '')

  try {
    const { token, baseHost } = await getSiteEagleEyeAccess(siteId)
    const frame = (await eagleEyeRecentPreviewFrame(token, baseHost, deviceId, 30)) ?? (await eagleEyePreviewFrame(token, baseHost, deviceId))
    if (!frame) return NextResponse.json({ error: 'No picture right now' }, { status: 502 })
    return new NextResponse(new Uint8Array(frame), { headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-store' } })
  } catch (e) {
    console.error('[mobile/camera]', siteId, e instanceof Error ? e.message : e)
    return NextResponse.json({ error: 'Camera unavailable' }, { status: 502 })
  }
}
