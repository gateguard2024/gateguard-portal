/**
 * /api/sites/[id]/people — the property's people in Nexus (residents table, migration 246).
 * GET  ?type=&attention=1&q=    → { people, counts, last_sync }
 * POST { action: 'sync' }                       → read Brivo now (never emails)
 * POST { action: 'import', people: CsvPerson[] } → CSV upload (never emails)
 * Invites (Phase 3, lib/people-invites.ts — the same sender the Manager portal will use):
 * GET  ?view=invites                             → { settings, log }
 * POST { action: 'settings', mode?, types?, text? }
 * POST { action: 'invite_preview', ids?: string[] } → { count, will_send[], skipped[] }  (sends nothing)
 * POST { action: 'invite', ids?: string[], confirm: <count from preview>, resend? }
 * POST { action: 'text', id }                    → text one person their link
 * POST { action: 'cancel', ids }  |  { action: 'do_not_invite', ids, value }
 * POST { action: 'remove_access', ids } → app key off now + their guest passes and invites cancelled
 * POST { action: 'restore_access', ids } → app key back on
 * Corporate, or an admin of a dealer org on this property.
 */
import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase'
import { getCurrentUser } from '@/lib/current-user'
import { canManageSite } from '@/lib/site-manage'
import { ensurePeopleFromAppAccess, importSitePeople, syncSitePeople, type CsvPerson } from '@/lib/site-people-sync'
import { MAX_PER_SEND, autoInviteNewPeople, cancelInvites, getInviteSettings, inviteLog, planInvites, saveInviteSettings, sendInvites, textInvite } from '@/lib/people-invites'

export const dynamic = 'force-dynamic'
export const maxDuration = 120

export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  if (!(await canManageSite(params.id))) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const sp = req.nextUrl.searchParams
  const db = createServiceClient()
  await ensurePeopleFromAppAccess(params.id).catch(() => 0) // move-in / pass people show up too
  if (sp.get('view') === 'invites') {
    return NextResponse.json({ settings: await getInviteSettings(params.id), log: await inviteLog(params.id), max_per_send: MAX_PER_SEND })
  }
  let q = db.from('residents')
    .select('id, first_name, last_name, email, phone, unit_number, person_type, source, brivo_groups, needs_attention, invite_status, do_not_invite, active, starts_on, ends_on, first_seen_at, last_synced_at')
    .eq('site_id', params.id).order('unit_number', { nullsFirst: false }).order('last_name').limit(2000)
  if (sp.get('type')) q = q.eq('person_type', sp.get('type')!)
  if (sp.get('attention') === '1') q = q.not('needs_attention', 'is', null)
  if (sp.get('inactive') !== '1') q = q.eq('active', true)
  const { data, error } = await q
  if (error) return NextResponse.json({ error: /person_type|site_id/.test(error.message) ? 'People need migration 246.' : error.message, people: [] }, { status: 500 })
  let people = (data ?? []) as (NonNullable<typeof data>[number] & { app_access?: 'on' | 'off' | null })[]
  const acc = (await db.from('resident_app_access').select('email, active').eq('site_id', params.id)).data ?? []
  const accBy = new Map(acc.map((a) => [String(a.email).toLowerCase(), a.active === true]))
  people = people.map((p) => ({ ...p, app_access: p.email && accBy.has(p.email.toLowerCase()) ? (accBy.get(p.email.toLowerCase()) ? 'on' : 'off') : null }))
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
  const user = await getCurrentUser()
  const by = user.id ?? 'staff'
  const baseUrl = req.nextUrl.origin
  const ids: string[] | undefined = Array.isArray(body.ids) ? body.ids.map(String) : undefined

  if (body.action === 'sync') {
    const r = await syncSitePeople(params.id)
    // Only does anything when the property is set to Automatic, and only for people new since then.
    const auto = r.ok ? await autoInviteNewPeople(params.id, baseUrl).catch(() => null) : null
    return NextResponse.json({ ...r, auto_invited: auto?.sent ?? 0 }, { status: r.ok ? 200 : 500 })
  }
  if (body.action === 'settings') {
    const r = await saveInviteSettings(params.id, { mode: body.mode, types: body.types, text: body.text })
    return r.error ? NextResponse.json({ error: r.error }, { status: 500 }) : NextResponse.json({ ok: true, settings: await getInviteSettings(params.id) })
  }
  if (body.action === 'invite_preview' || body.action === 'invite') {
    const settings = await getInviteSettings(params.id)
    if (settings.mode === 'off') return NextResponse.json({ error: 'Invites are Off for this property. Change the setting first.' }, { status: 400 })
    const plan = await planInvites(params.id, ids, { resend: body.resend === true })
    if (body.action === 'invite_preview') {
      return NextResponse.json({
        count: Math.min(plan.send.length, MAX_PER_SEND), over_limit: plan.send.length > MAX_PER_SEND,
        will_send: plan.send.slice(0, MAX_PER_SEND).map((p) => ({ id: p.id, name: `${p.first_name ?? ''} ${p.last_name ?? ''}`.trim(), email: p.email, unit: p.unit_number, type: p.person_type })),
        skipped: plan.skipped,
      })
    }
    // The count must match what staff saw in the preview — guards against emailing more people than they approved.
    const n = Math.min(plan.send.length, MAX_PER_SEND)
    if (Number(body.confirm) !== n) return NextResponse.json({ error: `The list changed — ${n} people would be emailed now. Preview again.` }, { status: 409 })
    const r = await sendInvites(params.id, plan.send, { by, baseUrl })
    return NextResponse.json({ ok: true, ...r })
  }
  if (body.action === 'text') {
    const r = await textInvite(params.id, String(body.id ?? ''), { by, baseUrl })
    return NextResponse.json(r, { status: r.ok ? 200 : 400 })
  }
  if (body.action === 'cancel' && ids?.length) {
    return NextResponse.json({ ok: true, cancelled: await cancelInvites(params.id, ids) })
  }
  if ((body.action === 'remove_access' || body.action === 'restore_access') && ids?.length) {
    const db = createServiceClient()
    const { data: ppl } = await db.from('residents').select('id, email').eq('site_id', params.id).in('id', ids)
    const emails = (ppl ?? []).map((p) => String(p.email ?? '').toLowerCase()).filter(Boolean)
    if (!emails.length) return NextResponse.json({ error: 'No email on file — nothing to turn off.' }, { status: 400 })
    const on = body.action === 'restore_access'
    const { data: acc } = await db.from('resident_app_access').update({ active: on, updated_at: new Date().toISOString() })
      .eq('site_id', params.id).in('email', emails).select('id')
    let passes = 0
    if (!on) {
      const r = await db.from('guest_passes').update({ status: 'cancelled', cancelled_by: user.name, cancelled_at: new Date().toISOString() })
        .eq('site_id', params.id).eq('status', 'active').in('host_email', emails).select('id')
      passes = r.data?.length ?? 0
      await cancelInvites(params.id, ids)
    }
    await db.from('site_events').insert({ site_id: params.id, event_type: 'app_access', event_source: 'nexus',
      title: `${on ? 'App access turned back on' : 'App access removed'}: ${emails.join(', ')}`, summary: `By ${user.name}` }).then(() => null, () => null)
    return NextResponse.json({ ok: true, keys: acc?.length ?? 0, passes })
  }
  if (body.action === 'do_not_invite' && ids?.length) {
    const { error } = await createServiceClient().from('residents').update({ do_not_invite: body.value === true }).eq('site_id', params.id).in('id', ids)
    return error ? NextResponse.json({ error: error.message }, { status: 500 }) : NextResponse.json({ ok: true })
  }
  if (body.action === 'import') {
    const people: CsvPerson[] = Array.isArray(body.people) ? body.people : []
    if (!people.length) return NextResponse.json({ error: 'No rows to import.' }, { status: 400 })
    const r = await importSitePeople(params.id, people)
    return NextResponse.json(r, { status: r.ok ? 200 : 500 })
  }
  return NextResponse.json({ error: 'Unknown action' }, { status: 400 })
}
