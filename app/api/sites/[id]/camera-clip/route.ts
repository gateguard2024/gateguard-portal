/**
 * GET /api/sites/[id]/camera-clip?camera_id=&ts=<ISO> — the recorded Eagle Eye clip at a moment,
 * for Nexus staff (same as the property portal's /api/portal/[slug]/camera-clip). Used by a person's
 * access record: each door event links to the camera at that door, at that time.
 */
import { NextRequest, NextResponse } from 'next/server'
import { canManageSite } from '@/lib/site-manage'
import { getSiteEagleEyeAccess, eagleEyeFindClip } from '@/lib/eagle-eye'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'
export const maxDuration = 60

export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  if (!(await canManageSite(params.id))) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const cameraId = req.nextUrl.searchParams.get('camera_id') ?? ''
  const ts = req.nextUrl.searchParams.get('ts') ?? new Date(Date.now() - 60_000).toISOString()
  if (!cameraId) return NextResponse.json({ error: 'camera_id required' }, { status: 400 })
  try {
    const { token, baseHost } = await getSiteEagleEyeAccess(params.id)
    const clip = await eagleEyeFindClip(token, baseHost, cameraId, ts)
    if (!clip) return NextResponse.json({ error: 'No recording found for that time (the camera system may no longer keep it).' }, { status: 404 })
    const range = req.headers.get('range')
    const res = await fetch(clip.url, { headers: { Authorization: `Bearer ${token}`, ...(range ? { Range: range } : {}) }, signal: AbortSignal.timeout(55_000) })
    if (!res.ok || !res.body) return NextResponse.json({ error: `Could not fetch the recording (${res.status}).` }, { status: 502 })
    const h = new Headers({ 'Content-Type': res.headers.get('content-type') || 'video/mp4', 'Cache-Control': 'no-store', 'X-Clip-Start': clip.start, 'Accept-Ranges': 'bytes' })
    for (const k of ['content-length', 'content-range']) { const v = res.headers.get(k); if (v) h.set(k, v) }
    return new NextResponse(res.body, { status: res.status, headers: h })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'Video unavailable' }, { status: 502 })
  }
}
