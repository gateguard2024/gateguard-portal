/**
 * GET /api/mobile/me — resident app: who am I and what can I open right now?
 * Auth: Clerk session token (Authorization: Bearer). Reads everything live, nothing cached
 * in the app, so a change in the portal or in Brivo shows on the next call.
 * Doors = the property's Openings switched "In resident app" (site_openings, migration 245);
 * guest entrances first. Cameras only on guest entrances (decided 2026-11-16).
 */
import { NextResponse } from 'next/server'
import { appDoors, brivoStatus, db, getAccessRows, getMobileCaller, siteDoors, tagResidentIfNew } from '@/lib/mobile-resident'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

export async function GET() {
  const caller = await getMobileCaller()
  if (!caller) return NextResponse.json({ error: 'Not signed in' }, { status: 401 })

  try {
    const rows = await getAccessRows(caller)
    if (rows.length) await tagResidentIfNew(caller)

    const siteIds = Array.from(new Set(rows.map(r => r.site_id)))
    const [{ data: sites }, { data: cams }] = await Promise.all([
      db().from('sites').select('id, name, address, city, state').in('id', siteIds.length ? siteIds : ['00000000-0000-0000-0000-000000000000']),
      db().from('door_cameras').select('site_id, door_id, camera_name, stream_url').in('site_id', siteIds.length ? siteIds : ['00000000-0000-0000-0000-000000000000']),
    ])

    const properties = await Promise.all(rows.map(async row => {
      const site = (sites ?? []).find(s => s.id === row.site_id)
      const base = {
        site_id: row.site_id,
        name: site?.name ?? 'Your property',
        address: [site?.address, site?.city, site?.state].filter(Boolean).join(', '),
        unit: row.unit_number,
      }
      try {
        const allowed = await appDoors(row.site_id)
        if (allowed.length === 0) return { ...base, status: 'not_set_up' as const, doors: [] }
        const { brivo, doors } = await siteDoors(row.site_id)
        const status = await brivoStatus(row, brivo)
        const live = new Set(doors.map(d => String(d.id)))
        const list = allowed
          // The opening's Brivo door must still exist in Brivo (ESP32 openings come in Phase 6).
          .filter(a => a.brivo_door_id && live.has(a.brivo_door_id))
          .sort((a, b) => Number(b.guest_entrance) - Number(a.guest_entrance) || a.sort_order - b.sort_order)
          .map(a => {
            const cam = a.guest_entrance ? (cams ?? []).find(c => c.site_id === row.site_id && c.door_id === a.brivo_door_id) : null
            return {
              id: a.door_id,
              name: a.door_name,
              guest_entrance: a.guest_entrance,
              camera: cam ? { name: cam.camera_name, stream_url: cam.stream_url } : null,
            }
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
