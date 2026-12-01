/**
 * /api/sites/[id]/people — the property's people in Nexus (residents table, migration 246).
 * GET  ?type=&attention=1&q=    → { people, counts, last_sync }
 * POST { action: 'sync' }                       → read Brivo now (never emails)
 * POST { action: 'import', people: CsvPerson[] } → CSV upload (never emails)
 * Corporate, or an admin of a dealer org on this property.
 */
import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase'
import { getCurrentUser } from '@/lib/current-user'
import { resolveOrgScope } from '@/lib/org-scope'
import { normalizeRole } from '@/lib/permissions'
import { importSitePeople, syncSitePeople, type CsvPerson } from '@/lib/site-people-sync'

export const dynamic = 'force-dynamic'
export const maxDuration = 120

async function canManageSite(siteId: string): Promise<boolean> {
  const user = await getCurrentUser()
  if (!user.isCorporate && normalizeRole(user.role) !== 'admin') return false
  const scope = await resolveOrgScope(user)
  if (scope.all) return true
  const { data } = await createServiceClient().from('sites').select('master_dealer_id, install_dealer_id, service_dealer_id, org_id').eq('id', siteId).maybeSingle()
  if (!data) return false
  return [data.master_dealer_id, data.install_dealer_id, data.service_dealer_id, data.org_id].some((o) => o && scope.ids.includes(o))
}

export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  if (!(await canManageSite(params.id))) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const sp = req.nextUrl.searchParams
  const db = createServiceClient()
  let q = db.from('residents')
    .select('id, first_name, last_name, email, phone, unit_number, person_type, source, brivo_groups, needs_attention, invite_status, do_not_invite, active, starts_on, ends_on, first_seen_at, last_synced_at')
    .eq('site_id', params.id).order('unit_number', { nullsFirst: false }).order('last_name').limit(2000)
  if (sp.get('type')) q = q.eq('person_type', sp.get('type')!)
  if (sp.get('attention') === '1') q = q.not('needs_attention', 'is', null)
  if (sp.get('inactive') !== '1') q = q.eq('active', true)
  const { data, error } = await q
  if (error) return NextResponse.json({ error: /person_type|site_id/.test(error.message) ? 'People need migration 246.' : error.message, people: [] }, { status: 500 })
  let people = data ?? []
  const term = (sp.get('q') ?? '').trim().toLowerCase()
  if (term) people = people.filter((p) => `${p.first_name} ${p.last_name} ${p.email ?? ''} ${p.unit_number ?? ''}`.toLowerCase().includes(term))
  const all = (await db.from('residents').select('person_type, needs_attention, active').eq('site_id', params.id)).data ?? []
  const act = all.filter((p) => p.active)
  const counts = {
    total: act.length,
    resident: act.filter((p) => p.person_type === 'resident').length,
    staff: act.filter((p) => p.person_type === 'staff').length,
    vendor: act.filter((p) => p.person_type === 'vendor').length,
    other: act.filter((p) => !['resident', 'staff', 'vendor'].includes(p.person_type)).length,
    attention: act.filter((p) => p.needs_attention).length,
    inactive: all.length - act.length,
  }
  const last = await db.from('residents').select('last_synced_at').eq('site_id', params.id).eq('source', 'brivo').order('last_synced_at', { ascending: false }).limit(1).maybeSingle()
  return NextResponse.json({ people, counts, last_sync: last.data?.last_synced_at ?? null })
}

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  if (!(await canManageSite(params.id))) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const body = await req.json().catch(() => ({}))
  if (body.action === 'sync') {
    const r = await syncSitePeople(params.id)
    return NextResponse.json(r, { status: r.ok ? 200 : 500 })
  }
  if (body.action === 'import') {
    const people: CsvPerson[] = Array.isArray(body.people) ? body.people : []
    if (!people.length) return NextResponse.json({ error: 'No rows to import.' }, { status: 400 })
    const r = await importSitePeople(params.id, people)
    return NextResponse.json(r, { status: r.ok ? 200 : 500 })
  }
  return NextResponse.json({ error: 'Unknown action' }, { status: 400 })
}
