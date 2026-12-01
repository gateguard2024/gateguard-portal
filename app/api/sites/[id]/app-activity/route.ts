/**
 * GET /api/sites/[id]/app-activity?days=7 — every open from the GateGuard Access app and from
 * GateGuard guest passes, plus pass / access changes, newest first. Staff only.
 * Sources: resident_door_opens (226) + site_events (guest_pass_open, guest_pass, app_access).
 */
import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase'
import { canManageSite } from '@/lib/site-manage'

export const dynamic = 'force-dynamic'

export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  if (!(await canManageSite(params.id))) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const days = Math.min(90, Math.max(1, Number(req.nextUrl.searchParams.get('days')) || 7))
  const since = new Date(Date.now() - days * 86_400_000).toISOString()
  const db = createServiceClient()
  const [opens, events, access, openings] = await Promise.all([
    db.from('resident_door_opens').select('id, access_id, door_id, door_name, result, detail, created_at').eq('site_id', params.id).gte('created_at', since).order('created_at', { ascending: false }).limit(400),
    db.from('site_events').select('id, event_type, title, summary, created_at').eq('site_id', params.id).in('event_type', ['guest_pass_open', 'guest_pass', 'app_access']).gte('created_at', since).order('created_at', { ascending: false }).limit(400),
    db.from('resident_app_access').select('id, first_name, last_name, email, unit_number').eq('site_id', params.id),
    db.from('site_openings').select('id, name, brivo_door_ids').eq('site_id', params.id),
  ])
  const who = new Map((access.data ?? []).map((a) => [a.id, `${a.first_name ?? ''} ${a.last_name ?? ''}`.trim() || a.email]))
  const unit = new Map((access.data ?? []).map((a) => [a.id, a.unit_number]))
  const doorName = (id: string) => (openings.data ?? []).find((o) => o.id === id || (o.brivo_door_ids ?? []).map(String).includes(id))?.name
  const rows = [
    ...(opens.data ?? []).map((o) => ({
      id: `o${o.id}`, at: o.created_at, source: 'app' as const, result: o.result as string,
      who: (o.access_id && who.get(o.access_id)) || 'App user', unit: (o.access_id && unit.get(o.access_id)) || null,
      what: o.door_name || doorName(String(o.door_id)) || 'Door', detail: o.result === 'opened' ? null : o.detail,
    })),
    ...(events.data ?? []).map((e) => {
      const open = e.event_type === 'guest_pass_open'
      const [guest, door] = open ? String(e.title ?? '').split(' opened ') : [e.summary ?? '', e.title ?? '']
      return { id: `e${e.id}`, at: e.created_at, source: open ? 'pass' as const : 'change' as const, result: open ? 'opened' : 'info', who: open ? `${guest} (guest)` : guest, unit: null, what: door || '', detail: null }
    }),
  ].sort((a, b) => (a.at < b.at ? 1 : -1)).slice(0, 500)
  return NextResponse.json({ rows, days })
}
