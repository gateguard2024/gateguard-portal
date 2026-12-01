/**
 * GET /api/sites/[id]/app-preview?type=resident         → exactly what that user type sees in the app:
 *                                                          { doors (in order, with camera), left_out (and why) }
 * GET /api/sites/[id]/app-preview?cameras=1             → the property's cameras (for the Camera in app picker)
 * GET /api/sites/[id]/app-preview?frame=<camera key>     → that camera's picture as the app gets it (or the reason)
 * Staff only (same check as People). Uses the app's own code (lib/app-cameras.ts) — no separate logic.
 */
import { NextRequest, NextResponse } from 'next/server'
import { canManageSite } from '@/lib/site-manage'
import { appDoorList, cameraFrame, siteCameras } from '@/lib/app-cameras'

export const dynamic = 'force-dynamic'
export const maxDuration = 30

export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  if (!(await canManageSite(params.id))) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const sp = req.nextUrl.searchParams
  if (sp.get('cameras') === '1') return NextResponse.json({ cameras: await siteCameras(params.id).catch(() => []) })
  const key = sp.get('frame')
  if (key) {
    const r = await cameraFrame(params.id, key)
    if ('error' in r) return NextResponse.json({ error: r.error }, { status: 502 })
    return new NextResponse(new Uint8Array(r.frame), { headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-store' } })
  }
  try {
    return NextResponse.json(await appDoorList(params.id, sp.get('type') || 'resident'))
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 })
  }
}
