/**
 * Which camera watches each door in the resident app — the SAME matching the property portal's
 * Access page uses (lib/door-cameras.ts): the opening's own cameras, Gate Watch, then the camera
 * name ("P2", "Phase 3"), across Eagle Eye and Nexus Edge. Camera list cached 5 min per property.
 */
import { memo } from '@/lib/memo'
import { siteVideo } from '@/lib/video'
import { doorCameraLinks, type LinkCam } from '@/lib/door-cameras'
import { appDoors, siteDoors, type AppDoor } from '@/lib/mobile-resident'
import { eagleEyePreviewFrame, eagleEyeRecentPreviewFrame, getSiteEagleEyeAccess } from '@/lib/eagle-eye'
import { edgeImage, getSiteEdge } from '@/lib/edge'

export async function siteCameras(siteId: string): Promise<LinkCam[]> {
  return memo(`app-cams:${siteId}`, 5 * 60_000, async () => {
    const r = await siteVideo(siteId, new URLSearchParams({ view: 'cameras' }), { userId: 'resident-app' }).catch(() => null)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const list = ((r?.body as any)?.cameras ?? []) as LinkCam[]
    return list.map((c) => ({ key: c.key, id: c.id, name: c.name, provider: c.provider }))
  })
}

/** opening id → its camera (or nothing). */
export async function appDoorCameras(siteId: string, doors: AppDoor[]): Promise<Record<string, LinkCam>> {
  const cameras = await siteCameras(siteId).catch(() => [] as LinkCam[])
  const byKey = new Map(cameras.map((c) => [c.key, c]))
  const asKey = (v: string) => (v.startsWith('een:') || v.startsWith('edge:') ? v : `een:${v}`)
  const out: Record<string, LinkCam> = {}
  const decided = new Set<string>()
  // 0. Staff's choice for the app (Who can open what → Camera in app) always wins.
  for (const d of doors) {
    if (!d.app_camera) continue
    decided.add(d.door_id)
    if (d.app_camera === 'none') continue
    const k = asKey(d.app_camera)
    out[d.door_id] = byKey.get(k) ?? { key: k, id: k.replace(/^(een|edge):/, ''), name: 'Camera', provider: k.startsWith('edge:') ? 'edge' : 'een' }
  }
  // 1. Cameras ticked on the opening itself.
  for (const d of doors) {
    if (decided.has(d.door_id)) continue
    const k = d.camera_ids.map(asKey).find((x) => byKey.has(x))
    if (k) out[d.door_id] = byKey.get(k)!
  }
  // 2. Portal matching by Brivo door (Gate Watch, name) — keyed by the opening's Brivo door.
  const rest = doors.filter((d) => !out[d.door_id] && !decided.has(d.door_id) && d.brivo_door_id)
  if (rest.length) {
    const links = await doorCameraLinks(siteId, rest.map((d) => ({ id: d.brivo_door_id!, name: d.door_name })), cameras).catch(() => ({} as Awaited<ReturnType<typeof doorCameraLinks>>))
    for (const d of rest) { const l = links[d.brivo_door_id!]; if (l) out[d.door_id] = l.camera }
  }
  return out
}

// ── Shared by the app (/api/mobile/*) and the staff preview (/api/sites/[id]/app-preview) ──

export interface AppDoorRow { id: string; name: string; guest_entrance: boolean; sort_order: number; camera: { key: string; name: string; provider: string } | null }

/** Exactly the doors (in order, with cameras) a person of this type sees in the app — and why any were left out. */
export async function appDoorList(siteId: string, personType?: string): Promise<{ doors: AppDoorRow[]; left_out: { name: string; why: string }[] }> {
  const allowed = await appDoors(siteId, personType)
  const { doors } = await siteDoors(siteId)
  const live = new Set(doors.map((d) => String(d.id)))
  const left_out: { name: string; why: string }[] = []
  const onBrivo = allowed.filter((a) => {
    if (!a.brivo_door_id) { left_out.push({ name: a.door_name, why: 'No Brivo door linked on its Opening' }); return false }
    if (!live.has(a.brivo_door_id)) { left_out.push({ name: a.door_name, why: 'Its Brivo door wasn’t found in Brivo' }); return false }
    return true
  })
  const camOf = await appDoorCameras(siteId, onBrivo).catch(() => ({} as Record<string, LinkCam>))
  const list = onBrivo
    // Staff order (↑ ↓ on Openings); ties: guest entrances first, then by name.
    .sort((a, b) => a.sort_order - b.sort_order || Number(b.guest_entrance) - Number(a.guest_entrance) || a.door_name.localeCompare(b.door_name))
    .map((a) => {
      const c = camOf[a.door_id]
      return { id: a.door_id, name: a.door_name, guest_entrance: a.guest_entrance, sort_order: a.sort_order, camera: c ? { key: c.key, name: c.name, provider: c.provider } : null }
    })
  return { doors: list, left_out }
}

/** One fresh JPEG from a camera key ("een:<id>" | "edge:<name>"), or the reason there isn't one. */
export async function cameraFrame(siteId: string, key: string): Promise<{ frame: Buffer } | { error: string }> {
  if (key.startsWith('edge:')) {
    const conn = await getSiteEdge(siteId).catch(() => null)
    if (!conn) return { error: 'This property’s Edge box isn’t connected in Nexus.' }
    const frame = await edgeImage(conn, siteId, key.slice(5), 6000)
    return frame ? { frame } : { error: 'The Edge box didn’t send a picture (offline or slow link).' }
  }
  const deviceId = key.replace(/^een:/, '')
  try {
    const { token, baseHost } = await getSiteEagleEyeAccess(siteId)
    // recordedImage returns the FIRST frame after the start time, so a wide window shows an old
    // picture (up to 30s behind). Ask for the last 4s first; widen only if that has nothing.
    const frame =
      (await eagleEyeRecentPreviewFrame(token, baseHost, deviceId, 4)) ??
      (await eagleEyeRecentPreviewFrame(token, baseHost, deviceId, 30)) ??
      (await eagleEyePreviewFrame(token, baseHost, deviceId))
    return frame ? { frame } : { error: 'Eagle Eye didn’t send a picture for this camera.' }
  } catch (e) {
    return { error: `Eagle Eye: ${e instanceof Error ? e.message : 'unavailable'}` }
  }
}
