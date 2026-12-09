/**
 * GET /api/mobile/me — resident app: who am I and what can I open right now?
 * Auth: Clerk session token (Authorization: Bearer). Reads everything live, nothing cached
 * in the app, so a change in the portal or in Brivo shows on the next call.
 * Doors = the property's Openings switched "In resident app" (site_openings, migration 245);
 * in the staff's order (↑ ↓). Camera on every door that has one, matched like the property portal
 * (lib/app-cameras.ts); the app shows them closed until tapped (Russel, 2026-12-01).
 */
import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@clerk/nextjs/server'
import { brivoStatus, db, getAccessRows, getMobileCaller, siteDoors, tagResidentIfNew, personTypeAt } from '@/lib/mobile-resident'
import { appDoorList } from '@/lib/app-cameras'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

/** Why a login was refused — no secrets, just enough to fix settings (App-Reliability.md, 2026-12-08). */
async function whyRefused(req: NextRequest) {
  const token = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '')
  const sk = process.env.CLERK_SECRET_KEY ?? ''
  const server = { secret: sk.startsWith('sk_live_') ? 'live' : sk.startsWith('sk_test_') ? 'test' : 'missing', jwt_key: process.env.CLERK_JWT_KEY ? 'set' : 'not set' }
  if (!token || token === 'null') return { reason: 'The app sent no login token.', server }
  let issuer = '?'
  try { issuer = String(JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()).iss ?? '?') } catch { /* not a JWT */ }
  try {
    await verifyToken(token, { secretKey: sk || undefined, jwtKey: process.env.CLERK_JWT_KEY || undefined })
    return { reason: 'Token is valid but the session was not accepted (middleware).', issuer, server }
  } catch (e) {
    return { reason: e instanceof Error ? e.message : String(e), issuer, server }
  }
}

export async function GET(req: NextRequest) {
  const caller = await getMobileCaller()
  if (!caller) {
    const why = await whyRefused(req).catch(() => null)
    console.error('[mobile/me] login refused', JSON.stringify(why))
    return NextResponse.json({ error: 'Not signed in', why }, { status: 401 })
  }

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
