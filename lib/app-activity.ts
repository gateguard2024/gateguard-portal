/**
 * GateGuard activity for a property: opens from the GateGuard Access app (resident_door_opens, incl.
 * refused tries + reason) and from GateGuard guest passes (site_events guest_pass_open), plus pass /
 * access changes. Merged into every activity feed: Nexus Systems → Activity, the property portal's
 * Activity, and /api/sites/[id]/app-activity.
 */
import { createServiceClient } from '@/lib/supabase'

export interface AppActivityRow {
  id: string; at: string; source: 'app' | 'pass' | 'change'
  result: 'opened' | 'denied' | 'error' | 'info'
  who: string; unit: string | null; what: string; detail: string | null
}

export async function appActivity(siteId: string, opts: { days?: number; limit?: number } = {}): Promise<AppActivityRow[]> {
  const days = Math.min(90, Math.max(1, opts.days ?? 7))
  const since = new Date(Date.now() - days * 86_400_000).toISOString()
  const db = createServiceClient()
  const [opens, events, access, openings] = await Promise.all([
    db.from('resident_door_opens').select('id, access_id, door_id, door_name, result, detail, created_at').eq('site_id', siteId).gte('created_at', since).order('created_at', { ascending: false }).limit(opts.limit ?? 400),
    db.from('site_events').select('id, event_type, title, summary, created_at').eq('site_id', siteId).in('event_type', ['guest_pass_open', 'guest_pass', 'app_access']).gte('created_at', since).order('created_at', { ascending: false }).limit(opts.limit ?? 400),
    db.from('resident_app_access').select('id, first_name, last_name, email, unit_number').eq('site_id', siteId),
    db.from('site_openings').select('id, name, brivo_door_ids').eq('site_id', siteId),
  ])
  const who = new Map((access.data ?? []).map((a) => [a.id, `${a.first_name ?? ''} ${a.last_name ?? ''}`.trim() || a.email]))
  const unit = new Map((access.data ?? []).map((a) => [a.id, a.unit_number]))
  const doorName = (id: string) => (openings.data ?? []).find((o) => o.id === id || (o.brivo_door_ids ?? []).map(String).includes(id))?.name
  return [
    ...(opens.data ?? []).map((o): AppActivityRow => ({
      id: `o${o.id}`, at: o.created_at, source: 'app', result: o.result as AppActivityRow['result'],
      who: (o.access_id && who.get(o.access_id)) || 'App user', unit: (o.access_id && unit.get(o.access_id)) || null,
      what: o.door_name || doorName(String(o.door_id)) || 'Door', detail: o.result === 'opened' ? null : o.detail,
    })),
    ...(events.data ?? []).map((e): AppActivityRow => {
      const open = e.event_type === 'guest_pass_open'
      const [guest, door] = open ? String(e.title ?? '').split(' opened ') : [e.summary ?? '', e.title ?? '']
      return { id: `e${e.id}`, at: e.created_at, source: open ? 'pass' : 'change', result: open ? 'opened' : 'info', who: open ? `${guest} (guest)` : guest, unit: null, what: door || '', detail: null }
    }),
  ].sort((a, b) => (a.at < b.at ? 1 : -1)).slice(0, opts.limit ?? 500)
}

/** One line for a feed: "Russel Feldman (Unit 1247) opened Phase 2 - Gate · GateGuard app". */
export function appActivityText(r: AppActivityRow): string {
  if (r.source === 'change') return `${r.what}${r.who ? ` · ${r.who}` : ''}`
  const name = `${r.who}${r.unit ? ` (Unit ${r.unit})` : ''}`
  const how = r.source === 'app' ? 'GateGuard app' : 'guest pass'
  return r.result === 'opened' ? `${name} opened ${r.what} · ${how}` : `${name} was refused at ${r.what} · ${how}${r.detail ? ` — ${r.detail}` : ''}`
}
