/**
 * lib/site-people-sync.ts — one property's people from its Brivo account into the
 * existing `residents` table (migration 246 made it per-property).
 *
 * Reuses lib/brivo.ts listBrivoUsersEx (already pages users, reads group membership
 * from brivo_group_members and finds the unit from "Unit 1247 – …" groups).
 *
 * SAFE BY DESIGN
 *  - Read-only on Brivo. Never emails or texts anyone (invites are Phase 3, by setting).
 *  - New people land with invite_status 'not_invited'.
 *  - Removals only when Brivo gave a complete list (all group memberships known and
 *    at least one person) — a half answer never switches people off.
 *  - People added by CSV / portal / move-in are never switched off by this sync.
 */
import { logAccessChanges, type AccessChange } from '@/lib/access-changes'
import { createServiceClient } from '@/lib/supabase'
import { getSiteBrivoToken, listBrivoUsersEx, type BrivoUser } from '@/lib/brivo'

export type PersonType = 'resident' | 'household' | 'staff' | 'vendor' | 'short_term' | 'guest' | 'other'

export interface SiteSyncResult {
  ok: boolean
  error?: string
  total: number          // people Brivo returned for this property
  added: number          // new to Nexus
  updated: number
  removed: number        // no longer in Brivo → active = false
  needsAttention: number
  groupsPending: number  // unit/group lookups still loading — run again in a minute
  skippedRemovals: boolean
  /** Missing from this sync but inside the 24-hour grace (nothing changed for them yet). */
  missing?: number
  /** Safety brake: people NOT removed / suspended because the change was too big to trust (link likely broken). */
  held?: number
  heldDetail?: string
}

/** User type from Brivo group names. A unit group means resident. */
export function personTypeFromGroups(groups: string[]): PersonType {
  const g = groups.map((x) => x.toLowerCase())
  if (g.some((x) => /\bunit\s*\d/.test(x))) return 'resident'
  if (g.some((x) => /vendor|contractor/.test(x))) return 'vendor'
  if (g.some((x) => /staff|maintenance|manager|leasing|corporate|management|employee/.test(x))) return 'staff'
  if (g.some((x) => /short.?term|airbnb|str\b|guest stay/.test(x))) return 'short_term'
  if (g.some((x) => /visitor|guest/.test(x))) return 'guest'
  // Brivo's PMS connector groups (Dec 21 2026): "<code> - <property> C" = Common (property-wide doors)
  // and "… M" = Main (unit doors). Brivo puts every resident it assigns to a unit (subsite) in them, so
  // membership = a resident. Checked after staff / vendor, who can also be in Common.
  if (g.some((x) => /\s-\s.+\s[cm]$/.test(x.trim()))) return 'resident'
  return 'other'
}

function attention(u: BrivoUser, type: PersonType, dupEmails: Set<string>): string | null {
  const email = (u.email ?? '').trim().toLowerCase()
  if (!email) return 'no_email'
  if (dupEmails.has(email)) return 'duplicate_email'
  if (type === 'resident' && !u.unitNumber) return 'no_unit'
  return null
}

async function siteOrgId(siteId: string): Promise<string | null> {
  const { data } = await createServiceClient().from('sites')
    .select('org_id, service_dealer_id, master_dealer_id').eq('id', siteId).maybeSingle()
  const s = data as { org_id?: string | null; service_dealer_id?: string | null; master_dealer_id?: string | null } | null
  return s?.org_id ?? s?.service_dealer_id ?? s?.master_dealer_id ?? null
}

/** Safety brake: more than this many removals or suspensions in one sync = probably a broken link, not move-outs. */
export const brakeLimit = (activeCount: number) => Math.max(10, Math.ceil(activeCount * 0.05))

/** Record how the people source is doing (migration 255). Never throws. */
async function noteSyncHealth(siteId: string, patch: Record<string, unknown>) {
  try {
    await createServiceClient().from('site_people_sync').upsert({ site_id: siteId, ...patch, updated_at: new Date().toISOString() }, { onConflict: 'site_id' })
  } catch { /* 255 not run yet */ }
}

/**
 * Brivo → People. A broken Brivo link (a management company change, a lost connector, an empty
 * answer) must never lock residents out, so big drops are HELD, not applied: if one sync would
 * remove or suspend more than brakeLimit() people, those people stay as they are, staff see it on
 * People, and only `confirmRemovals` (a person pressing Apply) lets it through. Normal move-outs
 * (a few a day) go through on their own.
 */
export async function syncSitePeople(siteId: string, opts: { confirmRemovals?: boolean } = {}): Promise<SiteSyncResult> {
  const out: SiteSyncResult = { ok: false, total: 0, added: 0, updated: 0, removed: 0, needsAttention: 0, groupsPending: 0, skippedRemovals: false }
  const db = createServiceClient()
  const started = new Date().toISOString()
  try {
    const orgId = await siteOrgId(siteId)
    if (!orgId) return { ...out, error: 'This property has no owning organization set.' }

    const { token, apiKey, brivoSiteId } = await getSiteBrivoToken(siteId)
    const { users, groupsPending } = await listBrivoUsersEx(token, apiKey, brivoSiteId)
    out.groupsPending = groupsPending
    out.total = users.length

    // Emails used by more than one person at this property → flag, don't guess.
    const seen = new Map<string, number>()
    for (const u of users) { const e = (u.email ?? '').trim().toLowerCase(); if (e) seen.set(e, (seen.get(e) ?? 0) + 1) }
    const dupEmails = new Set([...seen].filter(([, n]) => n > 1).map(([e]) => e))

    // Adopt legacy org-level rows (site_id null) for these people, so nothing doubles up.
    const ids = users.map((u) => u.id)
    for (let i = 0; i < ids.length; i += 200) {
      await db.from('residents').update({ site_id: siteId }).eq('org_id', orgId).is('site_id', null).in('brivo_user_id', ids.slice(i, i + 200))
    }

    const { data: existing } = await db.from('residents').select('id, brivo_user_id, active, brivo_groups, first_name, last_name, email').eq('site_id', siteId)
    const known = new Set((existing ?? []).map((r) => String(r.brivo_user_id)))
    const before = new Map((existing ?? []).filter((r) => r.brivo_user_id).map((r) => [String(r.brivo_user_id), r]))

    const now = new Date().toISOString()
    const rows = users.map((u) => {
      const type = personTypeFromGroups(u.groupNames)
      const need = attention(u, type, dupEmails)
      if (need) out.needsAttention++
      if (known.has(u.id)) out.updated++; else out.added++
      return {
        org_id: orgId,
        site_id: siteId,
        brivo_user_id: u.id,
        first_name: u.firstName || '(Unknown)',
        last_name: u.lastName || '',
        email: u.email ? u.email.trim().toLowerCase() : null,
        phone: u.phone,
        unit_number: u.unitNumber,
        person_type: type,
        source: 'brivo',
        brivo_groups: u.groupNames,
        needs_attention: need,
        active: u.active,
        last_synced_at: now,
        updated_at: now,
      }
    })
    // Brake 1: mass suspensions. If too many active people turn inactive at once, keep them active.
    const activeNow = (existing ?? []).filter((r) => r.active).length
    const limit = brakeLimit(activeNow)
    const suspending = rows.filter((r) => !r.active && before.get(r.brivo_user_id)?.active === true)
    if (suspending.length > limit && !opts.confirmRemovals) {
      for (const r of suspending) r.active = true
      out.held = (out.held ?? 0) + suspending.length
      out.heldDetail = `${suspending.length} people would be suspended`
    }

    for (let i = 0; i < rows.length; i += 500) {
      const { error } = await db.from('residents').upsert(rows.slice(i, i + 500), { onConflict: 'site_id,brivo_user_id' })
      if (error) throw new Error(/person_type|site_id|brivo_groups/.test(error.message) ? 'People need migration 246.' : error.message)
    }

    // Access log (migration 254): what changed in Brivo since the last sync. Changes made directly in
    // Brivo are dated when Nexus first SEES them (hourly); Brivo's own admin log has the exact minute.
    const changes: AccessChange[] = []
    const name = (r: { first_name?: string | null; last_name?: string | null }) => `${r.first_name ?? ''} ${r.last_name ?? ''}`.trim()
    const firstSync = before.size === 0
    for (const r of rows) {
      const old = before.get(r.brivo_user_id)
      const base = { site_id: siteId, email: r.email, brivo_user_id: r.brivo_user_id, person_name: name(r), source: 'brivo_sync' as const }
      if (!old) { if (!firstSync) changes.push({ ...base, change: 'brivo_added', detail: `Seen in Brivo for the first time${r.brivo_groups.length ? ` (groups: ${r.brivo_groups.join(', ')})` : ''}.`, after: { active: r.active, groups: r.brivo_groups } }); continue }
      if (old.active !== r.active) changes.push({ ...base, person_id: old.id, change: r.active ? 'brivo_reactivated' : 'brivo_suspended', detail: r.active ? 'Active again in Brivo.' : 'Suspended or turned off in Brivo.', before: { active: old.active }, after: { active: r.active } })
      const was = new Set((old.brivo_groups ?? []) as string[]), now = new Set(r.brivo_groups)
      const added = [...now].filter((g) => !was.has(g)), removed = [...was].filter((g) => !now.has(g))
      if (added.length || removed.length) changes.push({ ...base, person_id: old.id, change: 'brivo_groups_changed',
        detail: [added.length ? `Added to ${added.join(', ')}` : '', removed.length ? `Removed from ${removed.join(', ')}` : ''].filter(Boolean).join('; ') + ' (in Brivo).',
        before: { groups: [...was] }, after: { groups: [...now] } })
    }

    // People Brivo lists again (or still lists): clear "missing", and lift a sync suspension (migration 256).
    // Their app key, guest passes and call box listing come back with it — nothing was deleted.
    for (let i = 0; i < ids.length; i += 200) {
      await db.from('residents').update({ missing_since: null, suspended_at: null, suspended_reason: null })
        .eq('site_id', siteId).eq('active', true).in('brivo_user_id', ids.slice(i, i + 200))
        .or('missing_since.not.is.null,suspended_reason.not.is.null')
        .then(() => null, () => null)
      await db.from('residents').update({ suspended_reason: 'suspended_in_brivo', suspended_at: now })
        .eq('site_id', siteId).eq('active', false).is('suspended_reason', null).in('brivo_user_id', ids.slice(i, i + 200))
        .then(() => null, () => null)
    }

    // Suspensions: only on a complete, healthy answer (a failed or empty sync suspends nobody), only
    // Brivo-sourced people, and only after they've been missing for 24 HOURS of syncs. Never deleted.
    if (groupsPending === 0 && users.length > 0) {
      const live = new Set(ids)
      const { data: active } = await db.from('residents').select('id, brivo_user_id')
        .eq('site_id', siteId).eq('source', 'brivo').eq('active', true)
      const missingIds = (active ?? []).filter((r) => r.brivo_user_id && !live.has(String(r.brivo_user_id))).map((r) => r.id)
      let gone: string[] = []
      if (missingIds.length) {
        const ms = new Map<string, string | null>()
        let has256 = true
        for (let i = 0; i < missingIds.length && has256; i += 200) {
          const r = await db.from('residents').select('id, missing_since').in('id', missingIds.slice(i, i + 200))
          if (r.error) { has256 = false; break }
          for (const x of r.data ?? []) ms.set(String(x.id), x.missing_since as string | null)
        }
        if (!has256) {
          console.warn('[people sync] migration 256 not run — nobody suspended', siteId)
        } else {
          const first = missingIds.filter((id) => !ms.get(id))
          for (let i = 0; i < first.length; i += 200) await db.from('residents').update({ missing_since: now }).in('id', first.slice(i, i + 200))
          const cutoff = Date.now() - 24 * 3600_000
          gone = missingIds.filter((id) => { const t = ms.get(id); return !!t && Date.parse(t) <= cutoff })
          out.missing = missingIds.length - gone.length
        }
      }
      // Brake 2: mass removals (e.g. Brivo answered for a different / emptied account).
      if (gone.length > limit && !opts.confirmRemovals) {
        out.held = (out.held ?? 0) + gone.length
        out.heldDetail = [out.heldDetail, `${gone.length} people would be removed`].filter(Boolean).join(' and ')
        gone = []
      }
      for (let i = 0; i < gone.length; i += 200) {
        await db.from('residents').update({ active: false, last_synced_at: now, suspended_at: now, suspended_reason: 'not_in_source_24h' }).in('id', gone.slice(i, i + 200))
      }
      out.removed = gone.length
      const goneSet = new Set(gone)
      for (const r of existing ?? []) {
        if (!goneSet.has(r.id) || r.active === false) continue
        changes.push({ site_id: siteId, person_id: r.id, email: r.email, brivo_user_id: String(r.brivo_user_id), person_name: name(r),
          change: 'brivo_removed', detail: 'Suspended: not in Brivo for 24 hours (deleted or moved off this site in Brivo). Restored automatically if they come back.', before: { active: true }, after: { active: false }, source: 'brivo_sync' })
      }
    } else {
      out.skippedRemovals = true
    }

    // Held suspensions were reset to active above, so they never reach this log.
    await logAccessChanges(changes)
    out.ok = true
    await noteSyncHealth(siteId, {
      source: 'brivo', last_run_at: started, last_ok_at: started, last_error: null,
      held_removals: out.held ?? 0, held_at: out.held ? started : null,
      held_detail: out.held ? `${out.heldDetail}. Brivo answered with ${users.length} people (Nexus had ${activeNow} active).` : null,
    })
    await db.from('sync_log').insert({ org_id: orgId, sync_type: 'brivo_site_people', status: 'success', upserted: rows.length, deactivated: out.removed, error_msg: null })
      .then(() => null, () => null)
    return out
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    await noteSyncHealth(siteId, { source: 'brivo', last_run_at: started, last_error: msg, last_error_at: started })
    return { ...out, error: msg }
  }
}

export interface SyncHealth { state: 'ok' | 'stale' | 'broken' | 'held' | 'never'; last_ok_at: string | null; last_error: string | null; held: number; held_detail: string | null }

/** Link light for People: ok (≤ 2 h), stale (≤ 26 h), broken (error or older), held (brake waiting for staff). */
export async function syncHealth(siteId: string): Promise<SyncHealth | null> {
  const { data, error } = await createServiceClient().from('site_people_sync').select('*').eq('site_id', siteId).maybeSingle()
  if (error) return null
  if (!data) return { state: 'never', last_ok_at: null, last_error: null, held: 0, held_detail: null }
  const age = data.last_ok_at ? Date.now() - Date.parse(data.last_ok_at) : Infinity
  const erroredAfterOk = data.last_error_at && (!data.last_ok_at || Date.parse(data.last_error_at) > Date.parse(data.last_ok_at))
  const state: SyncHealth['state'] = data.held_removals > 0 ? 'held' : erroredAfterOk || age > 26 * 3600_000 ? 'broken' : age > 2 * 3600_000 ? 'stale' : 'ok'
  return { state, last_ok_at: data.last_ok_at, last_error: erroredAfterOk ? data.last_error : null, held: data.held_removals ?? 0, held_detail: data.held_detail ?? null }
}

export interface CsvPerson {
  first_name: string; last_name: string; email?: string; phone?: string; unit?: string
  type?: string; starts_on?: string; ends_on?: string
}

/** CSV upload (no-integration fallback). Matches by email at this property; never emails. */
export async function importSitePeople(siteId: string, people: CsvPerson[]): Promise<{ ok: boolean; added: number; updated: number; skipped: number; error?: string }> {
  const db = createServiceClient()
  const orgId = await siteOrgId(siteId)
  if (!orgId) return { ok: false, added: 0, updated: 0, skipped: 0, error: 'This property has no owning organization set.' }
  const types: PersonType[] = ['resident', 'household', 'staff', 'vendor', 'short_term', 'other']
  const date = (v?: string) => (v && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null)
  let added = 0, updated = 0, skipped = 0
  for (const p of people.slice(0, 5000)) {
    const first = (p.first_name ?? '').trim(), last = (p.last_name ?? '').trim()
    const email = (p.email ?? '').trim().toLowerCase() || null
    if (!first && !last) { skipped++; continue }
    const type = (types as string[]).includes((p.type ?? '').toLowerCase()) ? (p.type!.toLowerCase() as PersonType) : 'resident'
    const row = {
      org_id: orgId, site_id: siteId, first_name: first || '(Unknown)', last_name: last, email,
      phone: (p.phone ?? '').trim() || null, unit_number: (p.unit ?? '').trim() || null,
      person_type: type, source: 'csv', starts_on: date(p.starts_on), ends_on: date(p.ends_on),
      needs_attention: !email ? 'no_email' : type === 'resident' && !p.unit ? 'no_unit' : null,
      active: true, updated_at: new Date().toISOString(),
    }
    const match = email
      ? await db.from('residents').select('id').eq('site_id', siteId).eq('email', email).limit(1).maybeSingle()
      : { data: null }
    if (match.data) {
      const { error } = await db.from('residents').update(row).eq('id', (match.data as { id: string }).id)
      if (error) return { ok: false, added, updated, skipped, error: error.message }
      updated++
    } else {
      const { error } = await db.from('residents').insert(row)
      if (error) return { ok: false, added, updated, skipped, error: /person_type|site_id/.test(error.message) ? 'People need migration 246.' : error.message }
      added++
    }
  }
  return { ok: true, added, updated, skipped }
}

/**
 * Everyone with a GateGuard Access key at this property is on the people list — people who came
 * through move-in (or a staff pass) without being in Brivo/CSV get a row (source move_in), so staff can
 * see them and use Remove access. Idempotent; never emails.
 */
export async function ensurePeopleFromAppAccess(siteId: string): Promise<number> {
  const db = createServiceClient()
  const [{ data: acc }, { data: ppl }] = await Promise.all([
    db.from('resident_app_access').select('*').eq('site_id', siteId),
    db.from('residents').select('email').eq('site_id', siteId),
  ])
  const have = new Set((ppl ?? []).map((p) => String(p.email ?? '').toLowerCase()))
  const missing = (acc ?? []).filter((a) => a.email && !have.has(String(a.email).toLowerCase()))
  if (!missing.length) return 0
  const orgId = await siteOrgId(siteId)
  if (!orgId) return 0
  const types = ['resident', 'household', 'staff', 'vendor', 'short_term']
  const rows = missing.map((a) => ({
    org_id: orgId, site_id: siteId, first_name: a.first_name || '(Unknown)', last_name: a.last_name ?? '', email: String(a.email).toLowerCase(),
    unit_number: a.unit_number ?? null, person_type: types.includes(a.person_type) ? a.person_type : 'resident',
    source: 'move_in', invite_status: 'set_up', active: true, ends_on: a.ends_at ? String(a.ends_at).slice(0, 10) : null,
  }))
  const { error } = await db.from('residents').insert(rows)
  if (error) console.error('[people] from app access', siteId, error.message)
  return error ? 0 : rows.length
}

export interface NewPerson {
  first_name: string; last_name?: string; email?: string | null; phone?: string | null; unit?: string | null
  type?: string; starts_on?: string | null; ends_on?: string | null
}

/** Add (or update, matched by email) one person at this property — the "+ Add person" form. Never emails. */
export async function addSitePerson(siteId: string, p: NewPerson): Promise<{ ok: true; id: string; updated: boolean } | { ok: false; error: string }> {
  const db = createServiceClient()
  const first = (p.first_name ?? '').trim(), last = (p.last_name ?? '').trim()
  if (!first) return { ok: false, error: 'Enter a first name.' }
  const email = (p.email ?? '').trim().toLowerCase() || null
  if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return { ok: false, error: 'That email doesn’t look right.' }
  const types: PersonType[] = ['resident', 'household', 'staff', 'vendor', 'short_term', 'other']
  const type = (types as string[]).includes(p.type ?? '') ? (p.type as PersonType) : 'resident'
  const unit = (p.unit ?? '').trim() || null
  if ((type === 'resident' || type === 'household') && !unit) return { ok: false, error: 'Residents need a unit.' }
  const date = (v?: string | null) => (v && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null)
  const orgId = await siteOrgId(siteId)
  if (!orgId) return { ok: false, error: 'This property has no owning organization set.' }
  const row = {
    org_id: orgId, site_id: siteId, first_name: first, last_name: last, email, phone: (p.phone ?? '').trim() || null,
    unit_number: unit, person_type: type, source: 'portal', starts_on: date(p.starts_on), ends_on: date(p.ends_on),
    needs_attention: email ? null : 'no_email', active: true, do_not_invite: false, updated_at: new Date().toISOString(),
  }
  const match = email ? (await db.from('residents').select('id').eq('site_id', siteId).eq('email', email).limit(1).maybeSingle()).data : null
  if (match) {
    const { error } = await db.from('residents').update(row).eq('id', match.id)
    return error ? { ok: false, error: error.message } : { ok: true, id: match.id, updated: true }
  }
  const { data, error } = await db.from('residents').insert(row).select('id').single()
  return error || !data ? { ok: false, error: error?.message ?? 'Couldn’t add them.' } : { ok: true, id: data.id, updated: false }
}
