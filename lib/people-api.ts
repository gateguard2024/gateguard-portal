/**
 * /api/sites/[id]/people — the property's people in Nexus (residents table, migration 246).
 * GET  ?type=&attention=1&q=    → { people, counts, last_sync }
 * GET  ?view=record&person_id=&days=     → { record } one person's access record (lib/person-record.ts)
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
import { NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase'
import { PHOTO_BUCKET } from '@/lib/move-in'
import { assignBrivoFob, assignBrivoPin, assignBrivoUserToGroup, createBrivoUser, getSiteBrivoToken, listBrivoGroups } from '@/lib/brivo'
import { addSitePerson, ensurePeopleFromAppAccess, importSitePeople, syncHealth, syncSitePeople, type CsvPerson } from '@/lib/site-people-sync'
import { personRecord } from '@/lib/person-record'
import { logAccessChange, logAccessChanges, sourceOf } from '@/lib/access-changes'
import { MAX_PER_SEND, autoInviteNewPeople, cancelInvites, getInviteSettings, inviteLog, planInvites, saveInviteSettings, sendInvites, textInvite } from '@/lib/people-invites'


export async function peopleGET(siteId: string, sp: URLSearchParams) {
  const db = createServiceClient()
  await ensurePeopleFromAppAccess(siteId).catch(() => 0) // move-in / pass people show up too
  if (sp.get('view') === 'brivo_groups') {
    try {
      const t = await getSiteBrivoToken(siteId)
      const groups = (await listBrivoGroups(t.token, t.apiKey, t.brivoSiteId)).sort((a, b) => a.name.localeCompare(b.name))
      return NextResponse.json({ groups })
    } catch (e) { return NextResponse.json({ groups: [], error: e instanceof Error ? e.message : 'Brivo unavailable' }) }
  }
  // One person's full access record (Brivo status/groups/credentials, every door event, every access change).
  if (sp.get('view') === 'record') {
    // Not 'id': on /api/sites/[id]/… Next.js mixes the route's own [id] into the query and the
    // person id arrived empty (Dec 21 2026). Old 'id' still read as a fallback.
    const id = String(sp.get('person_id') || sp.get('id') || '')
    try {
      const rec = await personRecord(siteId, id, { days: Number(sp.get('days')) || 90, to: sp.get('to') ?? undefined })
      return rec ? NextResponse.json({ record: rec }) : NextResponse.json({ error: `Person not found (id ${id || 'missing'}).` }, { status: 404 })
    } catch (e) {
      console.error('[people record]', siteId, id, e)
      return NextResponse.json({ error: e instanceof Error ? e.message : 'Couldn’t build the record.' }, { status: 500 })
    }
  }
  if (sp.get('view') === 'invites') {
    return NextResponse.json({ settings: await getInviteSettings(siteId), log: await inviteLog(siteId), max_per_send: MAX_PER_SEND })
  }
  let q = db.from('residents')
    .select('id, first_name, last_name, email, phone, unit_number, person_type, source, brivo_groups, needs_attention, invite_status, do_not_invite, active, starts_on, ends_on, first_seen_at, last_synced_at')
    .eq('site_id', siteId).order('unit_number', { nullsFirst: false }).order('last_name').limit(2000)
  if (sp.get('type')) q = q.eq('person_type', sp.get('type')!)
  if (sp.get('attention') === '1') q = q.not('needs_attention', 'is', null)
  if (sp.get('inactive') !== '1') q = q.eq('active', true)
  const { data, error } = await q
  if (error) return NextResponse.json({ error: /person_type|site_id/.test(error.message) ? 'People need migration 246.' : error.message, people: [] }, { status: 500 })
  let people = (data ?? []) as (NonNullable<typeof data>[number] & { app_access?: 'on' | 'off' | null })[]
  const acc = (await db.from('resident_app_access').select('email, active').eq('site_id', siteId)).data ?? []
  const accBy = new Map(acc.map((a) => [String(a.email).toLowerCase(), a.active === true]))
  people = people.map((p) => ({ ...p, app_access: p.email && accBy.has(p.email.toLowerCase()) ? (accBy.get(p.email.toLowerCase()) ? 'on' : 'off') : null }))
  const term = (sp.get('q') ?? '').trim().toLowerCase()
  if (term) people = people.filter((p) => `${p.first_name} ${p.last_name} ${p.email ?? ''} ${p.unit_number ?? ''}`.toLowerCase().includes(term))
  const all = (await db.from('residents').select('person_type, needs_attention, active').eq('site_id', siteId)).data ?? []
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
  const last = await db.from('residents').select('last_synced_at').eq('site_id', siteId).eq('source', 'brivo').order('last_synced_at', { ascending: false }).limit(1).maybeSingle()
  return NextResponse.json({ people, counts, last_sync: last.data?.last_synced_at ?? null, health: await syncHealth(siteId).catch(() => null) })
}

export async function peoplePOST(siteId: string, body: Record<string, any>, actor: { id: string; name: string }, origin: string) {  // eslint-disable-line @typescript-eslint/no-explicit-any
  const user = actor
  const by = user.id ?? 'staff'
  const baseUrl = origin
  const ids: string[] | undefined = Array.isArray(body.ids) ? body.ids.map(String) : undefined

  if (body.action === 'sync') {
    // confirm: true = a person read the held changes and pressed Apply (safety brake override).
    const r = await syncSitePeople(siteId, { confirmRemovals: body.confirm === true })
    if (body.confirm === true && r.ok) {
      await logAccessChange({ site_id: siteId, change: 'sync_brake_override', detail: `Applied a large Brivo change by hand: ${r.removed} removed.`, source: sourceOf(user.id), actor_id: user.id, actor_name: user.name })
    }
    // Only does anything when the property is set to Automatic, and only for people new since then.
    const auto = r.ok ? await autoInviteNewPeople(siteId, baseUrl).catch(() => null) : null
    return NextResponse.json({ ...r, auto_invited: auto?.sent ?? 0 }, { status: r.ok ? 200 : 500 })
  }
  if (body.action === 'settings') {
    const r = await saveInviteSettings(siteId, { mode: body.mode, types: body.types, text: body.text })
    return r.error ? NextResponse.json({ error: r.error }, { status: 500 }) : NextResponse.json({ ok: true, settings: await getInviteSettings(siteId) })
  }
  if (body.action === 'invite_preview' || body.action === 'invite') {
    const settings = await getInviteSettings(siteId)
    if (settings.mode === 'off') return NextResponse.json({ error: 'Invites are Off for this property. Change the setting first.' }, { status: 400 })
    const plan = await planInvites(siteId, ids, { resend: body.resend === true })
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
    const r = await sendInvites(siteId, plan.send, { by, baseUrl })
    return NextResponse.json({ ok: true, ...r })
  }
  if (body.action === 'text') {
    const r = await textInvite(siteId, String(body.id ?? ''), { by, baseUrl })
    return NextResponse.json(r, { status: r.ok ? 200 : 400 })
  }
  if (body.action === 'cancel' && ids?.length) {
    return NextResponse.json({ ok: true, cancelled: await cancelInvites(siteId, ids) })
  }
  if ((body.action === 'remove_access' || body.action === 'restore_access') && ids?.length) {
    const db = createServiceClient()
    const { data: ppl } = await db.from('residents').select('id, email, first_name, last_name, brivo_user_id').eq('site_id', siteId).in('id', ids)
    const emails = (ppl ?? []).map((p) => String(p.email ?? '').toLowerCase()).filter(Boolean)
    if (!emails.length) return NextResponse.json({ error: 'No email on file — nothing to turn off.' }, { status: 400 })
    const on = body.action === 'restore_access'
    const { data: acc } = await db.from('resident_app_access').update({ active: on, updated_at: new Date().toISOString() })
      .eq('site_id', siteId).in('email', emails).select('id')
    let passes = 0
    if (!on) {
      const r = await db.from('guest_passes').update({ status: 'cancelled', cancelled_by: user.name, cancelled_at: new Date().toISOString() })
        .eq('site_id', siteId).eq('status', 'active').in('host_email', emails).select('id')
      passes = r.data?.length ?? 0
      await cancelInvites(siteId, ids)
    }
    await db.from('site_events').insert({ site_id: siteId, event_type: 'app_access', event_source: 'nexus',
      title: `${on ? 'App access turned back on' : 'App access removed'}: ${emails.join(', ')}`, summary: `By ${user.name}` }).then(() => null, () => null)
    await logAccessChanges((ppl ?? []).filter((p) => p.email).map((p) => ({
      site_id: siteId, person_id: p.id, email: p.email, brivo_user_id: p.brivo_user_id ? String(p.brivo_user_id) : null,
      person_name: `${p.first_name ?? ''} ${p.last_name ?? ''}`.trim(),
      change: on ? 'app_access_restored' : 'app_access_removed',
      detail: on ? 'GateGuard Access app key turned back on.' : `GateGuard Access app key turned off${passes ? `; ${passes} guest pass(es) and open invites cancelled` : '; open invites cancelled'}.`,
      before: { app_access: !on }, after: { app_access: on },
      source: sourceOf(user.id), actor_id: user.id, actor_name: user.name,
    })))
    return NextResponse.json({ ok: true, keys: acc?.length ?? 0, passes })
  }
  if (body.action === 'do_not_invite' && ids?.length) {
    const { error } = await createServiceClient().from('residents').update({ do_not_invite: body.value === true }).eq('site_id', siteId).in('id', ids)
    return error ? NextResponse.json({ error: error.message }, { status: 500 }) : NextResponse.json({ ok: true })
  }
  // "+ Add person": one person, then (if asked) their invite email — they're named on the form, so no preview.
  if (body.action === 'add') {
    const r = await addSitePerson(siteId, body.person ?? {})
    if (!r.ok) return NextResponse.json({ error: r.error }, { status: 400 })
    const db = createServiceClient()
    const notes: string[] = []

    // Photo (JPEG data URL from the form, resized in the browser) → private resident-photos bucket.
    const photo = typeof body.photo === 'string' ? body.photo : ''
    const m = /^data:image\/(jpeg|png);base64,([A-Za-z0-9+/=]+)$/.exec(photo)
    if (m && m[2].length < 2_000_000) {
      const path = `${siteId}/person-${r.id}.jpg`
      const { error } = await db.storage.from(PHOTO_BUCKET).upload(path, Buffer.from(m[2], 'base64'), { contentType: `image/${m[1]}`, upsert: true })
      if (error) notes.push(`Photo not saved (${error.message}).`)
      else await db.from('residents').update({ photo_path: path }).eq('id', r.id)
    }

    // Brivo (fobs, PINs, door groups) — only when the form asks for it. Passes never go to Brivo.
    const bv = body.brivo as { groups?: string[]; pin?: string; fob?: string } | undefined
    if (bv && ((bv.groups?.length ?? 0) > 0 || bv.pin || bv.fob)) {
      try {
        if (bv.pin && !/^\d{4,8}$/.test(String(bv.pin))) throw new Error('The gate PIN must be 4 to 8 digits.')
        const t = await getSiteBrivoToken(siteId)
        const allowed = new Set((await listBrivoGroups(t.token, t.apiKey, t.brivoSiteId)).map((g) => String(g.id)))
        const groups = (bv.groups ?? []).map(String).filter((g) => allowed.has(g))
        const p = body.person ?? {}
        const { data: cur } = await db.from('residents').select('brivo_user_id').eq('id', r.id).maybeSingle()
        let brivoId = cur?.brivo_user_id ? String(cur.brivo_user_id) : ''
        if (!brivoId) {
          brivoId = (await createBrivoUser(t.token, t.apiKey, {
            firstName: String(p.first_name ?? '').trim(), lastName: String(p.last_name ?? '').trim() || '-',
            email: p.email ? String(p.email).trim().toLowerCase() : null, phone: p.phone ? String(p.phone).trim() : null,
            externalId: p.unit ? String(p.unit).trim() : null, groupId: groups[0] ?? null,
          })).id
          await db.from('residents').update({ brivo_user_id: brivoId, brivo_groups: [] }).eq('id', r.id)
        }
        for (const g of groups.slice(brivoId && cur?.brivo_user_id ? 0 : 1)) await assignBrivoUserToGroup(t.token, t.apiKey, g, brivoId).catch(() => null)
        if (bv.pin) await assignBrivoPin(t.token, t.apiKey, brivoId, String(bv.pin))
        if (bv.fob) await assignBrivoFob(t.token, t.apiKey, brivoId, String(bv.fob))
        notes.push(`Added in Brivo${groups.length ? ` (${groups.length} group${groups.length === 1 ? '' : 's'})` : ''}${bv.pin ? ', PIN set' : ''}${bv.fob ? ', fob added' : ''}.`)
        await db.from('site_events').insert({ site_id: siteId, event_type: 'app_access', event_source: 'nexus', title: `Added in Brivo: ${p.first_name ?? ''} ${p.last_name ?? ''}`.trim(), summary: `By ${user.name}` }).then(() => null, () => null)
      } catch (e) {
        notes.push(`Brivo: ${e instanceof Error ? e.message : 'failed'}`)
      }
    }
    {
      const p = body.person ?? {}
      await logAccessChange({
        site_id: siteId, person_id: r.id, email: p.email ? String(p.email) : null,
        person_name: `${p.first_name ?? ''} ${p.last_name ?? ''}`.trim(),
        change: r.updated ? 'person_updated' : 'person_added',
        detail: [`${r.updated ? 'Updated' : 'Added'} as ${p.type ?? 'resident'}${p.unit ? `, unit ${p.unit}` : ''}`, ...notes.filter((n) => /^Added in Brivo/.test(n))].join('. ') + '.',
        after: { type: p.type ?? null, unit: p.unit ?? null, starts_on: p.starts_on ?? null, ends_on: p.ends_on ?? null, brivo_groups: bv?.groups ?? [], pin_set: !!bv?.pin, fob_added: !!bv?.fob },
        source: sourceOf(user.id), actor_id: user.id, actor_name: user.name,
      })
    }
    let invited = false
    let inviteError: string | null = null
    if (body.invite === true) {
      const settings = await getInviteSettings(siteId)
      if (settings.mode === 'off') inviteError = 'Invites are Off for this property, so no email was sent.'
      else {
        const plan = await planInvites(siteId, [r.id], { resend: false })
        if (!plan.send.length) inviteError = plan.skipped[0] ? `Not invited: ${plan.skipped[0].reason.replace(/_/g, ' ')}.` : 'Not invited.'
        else {
          const sent = await sendInvites(siteId, plan.send, { by: user.id, baseUrl: origin })
          invited = sent.sent > 0
          if (!invited) inviteError = sent.failed[0]?.error ?? 'The invite email didn’t send.'
        }
      }
    }
    return NextResponse.json({ ok: true, id: r.id, updated: r.updated, invited, invite_error: inviteError, notes })
  }
  if (body.action === 'import') {
    const people: CsvPerson[] = Array.isArray(body.people) ? body.people : []
    if (!people.length) return NextResponse.json({ error: 'No rows to import.' }, { status: 400 })
    const r = await importSitePeople(siteId, people)
    return NextResponse.json(r, { status: r.ok ? 200 : 500 })
  }
  return NextResponse.json({ error: 'Unknown action' }, { status: 400 })
}
