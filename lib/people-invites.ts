/**
 * Phase 3 — invite people from the property's list (residents table, migration 246) to set up
 * GateGuard Access. ONE sender used by Nexus (Systems → People) and, next, the Manager portal.
 *
 * Safety (Russel, 2026-12-01: "make sure we are not going to email everyone"):
 *  - Nothing here runs on its own except autoInviteNewPeople(), and only when the property is set
 *    to Automatic — and then only for people first seen AFTER Automatic was switched on.
 *  - Every send is a staff action with a preview + count first; max MAX_PER_SEND per press.
 *  - Skips: no email, "don't invite", wrong person type, already invited / set up, inactive.
 *  - The log is move_in_invites (who, when, how many times, by whom).
 */
import { createServiceClient } from '@/lib/supabase'
import { createInvite, sendSetupInvite } from '@/lib/resident-setup-send'
import { setupUrl } from '@/lib/move-in'
import { sendText } from '@/lib/sms'

export const MAX_PER_SEND = 200
export type InviteMode = 'off' | 'review' | 'auto'
export interface InviteSettings { mode: InviteMode; types: string[]; text: boolean; autoSince: string | null }

const OPEN = ['created', 'sent', 'opened', 'in_progress']

export async function getInviteSettings(siteId: string): Promise<InviteSettings> {
  const { data, error } = await createServiceClient().from('sites')
    .select('resident_invite_mode, resident_invite_types, resident_invite_text, resident_invite_auto_since').eq('id', siteId).maybeSingle()
  if (error || !data) return { mode: 'review', types: ['resident', 'household'], text: false, autoSince: null }
  return {
    mode: (data.resident_invite_mode ?? 'review') as InviteMode,
    types: data.resident_invite_types ?? ['resident', 'household'],
    text: data.resident_invite_text === true,
    autoSince: data.resident_invite_auto_since ?? null,
  }
}

export async function saveInviteSettings(siteId: string, s: Partial<Omit<InviteSettings, 'autoSince'>>): Promise<{ error?: string }> {
  const db = createServiceClient()
  const cur = await getInviteSettings(siteId)
  const upd: Record<string, unknown> = {}
  if (s.mode && ['off', 'review', 'auto'].includes(s.mode)) {
    upd.resident_invite_mode = s.mode
    // Turning Automatic on starts the clock now — the people already listed are never auto-emailed.
    if (s.mode === 'auto' && cur.mode !== 'auto') upd.resident_invite_auto_since = new Date().toISOString()
    if (s.mode !== 'auto') upd.resident_invite_auto_since = null
  }
  if (Array.isArray(s.types)) upd.resident_invite_types = s.types.filter((t) => ['resident', 'household', 'staff', 'vendor', 'short_term', 'other'].includes(t))
  if (typeof s.text === 'boolean') upd.resident_invite_text = s.text
  const { error } = await db.from('sites').update(upd).eq('id', siteId)
  if (error) return { error: /resident_invite/.test(error.message) ? 'Invites need migration 247.' : error.message }
  return {}
}

interface Person {
  id: string; first_name: string | null; last_name: string | null; email: string | null; phone: string | null
  unit_number: string | null; person_type: string; starts_on: string | null; ends_on: string | null
  invite_status: string; do_not_invite: boolean; active: boolean; first_seen_at: string
}
export type SkipReason = 'no_email' | 'do_not_invite' | 'type_off' | 'already_invited' | 'has_app' | 'inactive'
export interface InvitePlan { send: Person[]; skipped: { id: string; name: string; reason: SkipReason }[] }

const name = (p: Person) => `${p.first_name ?? ''} ${p.last_name ?? ''}`.trim() || p.email || 'Someone'

/** Who would get an email if staff pressed Invite now. `ids` = selected people; omit = everyone eligible. */
export async function planInvites(siteId: string, ids?: string[], opts: { resend?: boolean } = {}): Promise<InvitePlan> {
  const db = createServiceClient()
  const settings = await getInviteSettings(siteId)
  let q = db.from('residents')
    .select('id, first_name, last_name, email, phone, unit_number, person_type, starts_on, ends_on, invite_status, do_not_invite, active, first_seen_at')
    .eq('site_id', siteId)
  if (ids?.length) q = q.in('id', ids.slice(0, 2000))
  else q = q.eq('active', true)
  const { data } = await q.limit(5000)
  const people = (data ?? []) as Person[]
  const { data: open } = await db.from('move_in_invites').select('resident_id, email, status').eq('site_id', siteId).in('status', OPEN)
  const invited = new Set((open ?? []).flatMap((o) => [o.resident_id, o.email]).filter(Boolean) as string[])

  const plan: InvitePlan = { send: [], skipped: [] }
  const seen = new Set<string>()
  for (const p of people) {
    const email = p.email?.trim().toLowerCase() ?? ''
    let reason: SkipReason | null = null
    if (!p.active) reason = 'inactive'
    else if (!email) reason = 'no_email'
    else if (p.do_not_invite) reason = 'do_not_invite'
    else if (p.invite_status === 'set_up') reason = 'has_app'
    else if (!ids?.length && !settings.types.includes(p.person_type)) reason = 'type_off' // picked by hand = staff's call
    else if (!opts.resend && (invited.has(p.id) || invited.has(email))) reason = 'already_invited'
    else if (seen.has(email)) reason = 'already_invited'
    if (reason) plan.skipped.push({ id: p.id, name: name(p), reason })
    else { plan.send.push(p); seen.add(email) }
  }
  return plan
}

/** Create (or reuse) each person's setup link and email it. Staff action — call after showing planInvites(). */
export async function sendInvites(siteId: string, people: Person[], opts: { by: string; baseUrl?: string; source?: 'people' | 'auto' }): Promise<{ sent: number; failed: { name: string; error: string }[]; texted: number }> {
  const db = createServiceClient()
  const settings = await getInviteSettings(siteId)
  const out = { sent: 0, failed: [] as { name: string; error: string }[], texted: 0 }
  for (const p of people.slice(0, MAX_PER_SEND)) {
    const email = p.email!.trim().toLowerCase()
    // Reuse an open invite (resend) instead of making a second link.
    const { data: existing } = await db.from('move_in_invites').select('id, token, status').eq('site_id', siteId)
      .or(`resident_id.eq.${p.id},email.eq.${email}`).in('status', OPEN).order('created_at', { ascending: false }).limit(1).maybeSingle()
    let inviteId = existing?.id as string | undefined
    let token = existing?.token as string | undefined
    const reminder = !!existing
    if (!inviteId) {
      const staffType = ['staff', 'vendor'].includes(p.person_type)
      const r = await createInvite({
        siteId, email, firstName: p.first_name, lastName: p.last_name, phone: p.phone, unit: p.unit_number,
        moveInDate: p.starts_on, leaseEndDate: p.ends_on, createdBy: opts.by,
        // Staff and vendors don't pay the resident parking & access fee.
        ...(staffType ? { feeCents: 0, feePaidBy: 'property' as const } : {}),
      })
      if (!r.invite) { out.failed.push({ name: name(p), error: r.error ?? 'Could not create invite' }); continue }
      inviteId = r.invite.id; token = r.invite.token
      const audience = p.starts_on && p.starts_on > new Date().toISOString().slice(0, 10) ? 'new' : 'current'
      await db.from('move_in_invites').update({ resident_id: p.id, person_type: p.person_type, audience, source: opts.source ?? 'people' }).eq('id', inviteId)
    }
    const s = await sendSetupInvite(inviteId, { reminder, baseUrl: opts.baseUrl })
    if (!s.ok) { out.failed.push({ name: name(p), error: s.error ?? 'Email failed' }); continue }
    out.sent++
    await db.from('residents').update({ invite_status: 'sent', updated_at: new Date().toISOString() }).eq('id', p.id)
    if (settings.text && p.phone && token) {
      const t = await sendText(p.phone, `${p.first_name ? `Hi ${p.first_name}, ` : ''}set up your gate access for ${await siteName(siteId)}: ${setupUrl(token, opts.baseUrl)}`)
      if (t.ok) { out.texted++; await db.from('move_in_invites').update({ texted_at: new Date().toISOString() }).eq('id', inviteId) }
    }
  }
  return out
}

/** Text one person their setup link (staff button). Creates the invite if needed, never emails. */
export async function textInvite(siteId: string, personId: string, opts: { by: string; baseUrl?: string }): Promise<{ ok: boolean; error?: string }> {
  const db = createServiceClient()
  const { data: p } = await db.from('residents').select('*').eq('id', personId).eq('site_id', siteId).maybeSingle()
  if (!p) return { ok: false, error: 'Person not found.' }
  if (!p.phone) return { ok: false, error: 'No mobile number for this person.' }
  if (!p.email) return { ok: false, error: 'Add an email first — it is their sign-in.' }
  let { data: inv } = await db.from('move_in_invites').select('id, token').eq('site_id', siteId)
    .or(`resident_id.eq.${p.id},email.eq.${String(p.email).toLowerCase()}`).in('status', OPEN).limit(1).maybeSingle()
  if (!inv) {
    const r = await createInvite({ siteId, email: p.email, firstName: p.first_name, lastName: p.last_name, phone: p.phone, unit: p.unit_number, createdBy: opts.by })
    if (!r.invite) return { ok: false, error: r.error }
    await db.from('move_in_invites').update({ resident_id: p.id, person_type: p.person_type, audience: 'current', source: 'people' }).eq('id', r.invite.id)
    inv = { id: r.invite.id, token: r.invite.token }
  }
  const t = await sendText(p.phone, `${p.first_name ? `Hi ${p.first_name}, ` : ''}set up your gate access for ${await siteName(siteId)}: ${setupUrl(inv.token, opts.baseUrl)}`)
  if (!t.ok) return { ok: false, error: t.error }
  await db.from('move_in_invites').update({ texted_at: new Date().toISOString(), status: 'sent' }).eq('id', inv.id).eq('status', 'created')
  await db.from('residents').update({ invite_status: 'sent' }).eq('id', p.id).neq('invite_status', 'set_up')
  return { ok: true }
}

/** Cancel open invites for these people (their link stops working). */
export async function cancelInvites(siteId: string, ids: string[]): Promise<number> {
  const db = createServiceClient()
  const { data } = await db.from('move_in_invites').update({ status: 'cancelled', updated_at: new Date().toISOString() })
    .eq('site_id', siteId).in('resident_id', ids).in('status', OPEN).select('id')
  await db.from('residents').update({ invite_status: 'not_invited' }).eq('site_id', siteId).in('id', ids).eq('invite_status', 'sent')
  return data?.length ?? 0
}

/** Automatic mode only: invite people Nexus first saw after Automatic was switched on. Called after a sync. */
export async function autoInviteNewPeople(siteId: string, baseUrl?: string): Promise<{ sent: number } | null> {
  const s = await getInviteSettings(siteId)
  if (s.mode !== 'auto' || !s.autoSince) return null
  const plan = await planInvites(siteId)
  const fresh = plan.send.filter((p) => p.first_seen_at > s.autoSince!).slice(0, 50) // hard cap per run
  if (!fresh.length) return { sent: 0 }
  const r = await sendInvites(siteId, fresh, { by: 'auto', baseUrl, source: 'auto' })
  return { sent: r.sent }
}

/** Send log: the property's invites, newest first. */
export async function inviteLog(siteId: string, limit = 100) {
  const { data } = await createServiceClient().from('move_in_invites')
    .select('id, email, first_name, last_name, unit_number, person_type, status, sent_count, last_sent_at, texted_at, completed_at, created_by, source, created_at')
    .eq('site_id', siteId).order('updated_at', { ascending: false }).limit(limit)
  return data ?? []
}

async function siteName(siteId: string) {
  const { data } = await createServiceClient().from('sites').select('name').eq('id', siteId).maybeSingle()
  return data?.name ?? 'your community'
}
