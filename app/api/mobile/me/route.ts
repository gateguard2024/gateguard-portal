/**
 * GET /api/mobile/me — resident app: who am I and what can I open right now?
 * Auth: Clerk session token (Authorization: Bearer). Reads everything live, nothing cached
 * in the app, so a change in the portal or in Brivo shows on the next call.
 * Doors = the property's Openings switched "In resident app" (site_openings, migration 245);
 * in the staff's order (↑ ↓). Camera on every door that has one, matched like the property portal
 * (lib/app-cameras.ts); the app shows them closed until tapped (Russel, 2026-12-01).
 */
import { NextResponse } from 'next/server'
import { brivoStatus, db, getAccessRows, getMobileCaller, siteDoors, tagResidentIfNew, personTypeAt } from '@/lib/mobile-resident'
import { appDoorList } from '@/lib/app-cameras'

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
        const { doors: rowsOut } = await appDoorList(row.site_id, await personTypeAt(row))
        if (rowsOut.length === 0) return { ...base, status: 'not_set_up' as const, doors: [] }
        const { brivo } = await siteDoors(row.site_id)
        const status = await brivoStatus(row, brivo)
        const list = rowsOut.map(d => ({ id: d.id, name: d.name, guest_entrance: d.guest_entrance, camera: d.camera ? { name: d.camera.name, stream_url: null, live: true, provider: d.camera.provider } : null }))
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
