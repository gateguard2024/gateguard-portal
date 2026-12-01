/**
 * GET /api/mobile/me — resident app: who am I and what can I open right now?
 * Auth: Clerk session token (Authorization: Bearer). Reads everything live, nothing cached
 * in the app, so a change in the portal or in Brivo shows on the next call.
 * Doors = the property's Openings switched "In resident app" (site_openings, migration 245);
 * in the staff's order (↑ ↓). Camera on every door that has one, matched like the property portal
 * (lib/app-cameras.ts); the app shows them closed until tapped (Russel, 2026-12-01).
 */
import { NextResponse } from 'next/server'
import { appDoors, brivoStatus, db, getAccessRows, getMobileCaller, siteDoors, tagResidentIfNew, personTypeAt } from '@/lib/mobile-resident'
import { appDoorCameras } from '@/lib/app-cameras'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

export async function GET() {
  const caller = await getMobileCaller()
  if (!caller) return NextResponse.json({ error: 'Not signed in' }, { status: 401 })

  try {
    const rows = await getAccessRows(caller)
    if (rows.length) await tagResidentIfNew(caller)

    const siteIds = Array.from(new Set(rows.map(r => r.site_id)))
    const { data: sites } = await db().from('sites').select('id, name, address, city, state').in('id', siteIds.length ? siteIds : ['00000000-0000-0000-0000-000000000000'])

    const properties = await Promise.all(rows.map(async row => {
      const site = (sites ?? []).find(s => s.id === row.site_id)
      const base = {
        site_id: row.site_id,
        name: site?.name ?? 'Your property',
        address: [site?.address, site?.city, site?.state].filter(Boolean).join(', '),
        unit: row.unit_number,
      }
      try {
        const allowed = await appDoors(row.site_id, await personTypeAt(row))
        if (allowed.length === 0) return { ...base, status: 'not_set_up' as const, doors: [] }
        const { brivo, doors } = await siteDoors(row.site_id)
        const status = await brivoStatus(row, brivo)
        const live = new Set(doors.map(d => String(d.id)))
        const onBrivo = allowed.filter(a => a.brivo_door_id && live.has(a.brivo_door_id)) // ESP32 openings: Phase 6
        // Same camera matching as the property portal's Access page (lib/app-cameras.ts). Every door with a camera.
        const camOf = await appDoorCameras(row.site_id, onBrivo).catch(() => ({} as Record<string, { key: string; name: string; provider: string }>))
        const list = onBrivo
          // Staff order (↑ ↓ on Openings); ties: guest entrances first, then by name.
          .sort((a, b) => a.sort_order - b.sort_order || Number(b.guest_entrance) - Number(a.guest_entrance) || a.door_name.localeCompare(b.door_name))
          .map(a => {
            const c = camOf[a.door_id]
            return { id: a.door_id, name: a.door_name, guest_entrance: a.guest_entrance, camera: c ? { name: c.name, stream_url: null, live: true, provider: c.provider } : null }
          })
        return { ...base, status, doors: status === 'active' ? list : [] }
      } catch (e) {
        console.error('[mobile/me] site', row.site_id, e)
        return { ...base, status: 'unavailable' as const, doors: [] }
      }
    }))

    return NextResponse.json({
      user: { name: caller.name, email: caller.emails[0] ?? null },
      properties,
    })
  } catch (e) {
    console.error('[mobile/me]', e)
    return NextResponse.json({ error: 'Could not load your access. Please try again.' }, { status: 500 })
  }
}
