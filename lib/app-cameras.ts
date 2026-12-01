/**
 * Which camera watches each door in the resident app — the SAME matching the property portal's
 * Access page uses (lib/door-cameras.ts): the opening's own cameras, Gate Watch, then the camera
 * name ("P2", "Phase 3"), across Eagle Eye and Nexus Edge. Camera list cached 5 min per property.
 */
import { memo } from '@/lib/memo'
import { siteVideo } from '@/lib/video'
import { doorCameraLinks, type LinkCam } from '@/lib/door-cameras'
import type { AppDoor } from '@/lib/mobile-resident'

async function siteCameras(siteId: string): Promise<LinkCam[]> {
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
  if (!cameras.length) return {}
  const byKey = new Map(cameras.map((c) => [c.key, c]))
  const asKey = (v: string) => (v.startsWith('een:') || v.startsWith('edge:') ? v : `een:${v}`)
  const out: Record<string, LinkCam> = {}
  // 1. Cameras ticked on the opening itself.
  for (const d of doors) {
    const k = d.camera_ids.map(asKey).find((x) => byKey.has(x))
    if (k) out[d.door_id] = byKey.get(k)!
  }
  // 2. Portal matching by Brivo door (Gate Watch, name) — keyed by the opening's Brivo door.
  const rest = doors.filter((d) => !out[d.door_id] && d.brivo_door_id)
  if (rest.length) {
    const links = await doorCameraLinks(siteId, rest.map((d) => ({ id: d.brivo_door_id!, name: d.door_name })), cameras).catch(() => ({} as Awaited<ReturnType<typeof doorCameraLinks>>))
    for (const d of rest) { const l = links[d.brivo_door_id!]; if (l) out[d.door_id] = l.camera }
  }
  return out
}
