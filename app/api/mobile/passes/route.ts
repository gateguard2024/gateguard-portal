/**
 * /api/mobile/passes?site_id=  — the app's Guests tab (lib/passes.ts).
 * GET  → { rule: { allow, max_days, max_active } , host_type, passes (mine) }
 * POST { site_id, action: 'create', first_name, last_name, email, phone?, starts_at, ends_at }
 * POST { site_id, action: 'cancel', pass_id }   (own passes only)
 * The host's user type comes from the property's people list (residents table); no row = resident.
 */
import { NextRequest, NextResponse } from 'next/server'
import { db, getAccessRows, getMobileCaller } from '@/lib/mobile-resident'
import { cancelPass, createPass, getGuestSettings, listPasses, passDoors, type HostType } from '@/lib/passes'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

async function host(req: NextRequest, siteId: string) {
  const caller = await getMobileCaller()
  if (!caller) return { error: NextResponse.json({ error: 'Not signed in' }, { status: 401 }) }
  const row = (await getAccessRows(caller)).find((r) => r.site_id === siteId)
  if (!row) return { error: NextResponse.json({ error: 'No access' }, { status: 403 }) }
  const { data: person } = await db().from('residents').select('id, person_type, unit_number').eq('site_id', siteId).eq('email', row.email).eq('active', true).limit(1).maybeSingle()
  const t = person?.person_type
  const hostType: HostType = t === 'household' || t === 'vendor' || t === 'short_term' || t === 'staff' ? t : 'resident'
  return { caller, row, hostType, residentId: (person?.id as string) ?? null, unit: (person?.unit_number as string) ?? row.unit_number }
}

export async function GET(req: NextRequest) {
  const siteId = req.nextUrl.searchParams.get('site_id') ?? ''
  const h = await host(req, siteId)
  if ('error' in h) return h.error
  const s = await getGuestSettings(siteId)
  const rule = s.rules[h.hostType] ?? { allow: false, max_days: 1, max_active: 0 }
  const passes = await listPasses(siteId, { hostEmail: h.row.email, limit: 50 })
  const doors = await passDoors(siteId, 'guest')
  return NextResponse.json({ host_type: h.hostType, rule: { ...rule, allow: rule.allow && doors.length > 0 }, passes })
}

export async function POST(req: NextRequest) {
  const b = await req.json().catch(() => ({}))
  const siteId = String(b.site_id ?? '')
  const h = await host(req, siteId)
  if ('error' in h) return h.error
  if (b.action === 'cancel') {
    const r = await cancelPass(siteId, String(b.pass_id ?? ''), h.caller.name || h.row.email, h.row.email)
    return NextResponse.json(r, { status: r.ok ? 200 : 400 })
  }
  const r = await createPass({
    siteId, type: 'guest', firstName: String(b.first_name ?? ''), lastName: String(b.last_name ?? ''), email: b.email ?? null, phone: b.phone ?? null,
    startsAt: String(b.starts_at ?? ''), endsAt: String(b.ends_at ?? ''), baseUrl: req.nextUrl.origin,
    host: { kind: 'app', userId: h.caller.userId, name: h.caller.name || `${h.row.first_name ?? ''} ${h.row.last_name ?? ''}`.trim(), email: h.row.email, hostType: h.hostType, residentId: h.residentId, unit: h.unit },
  })
  return NextResponse.json(r, { status: r.ok ? 200 : 400 })
}
