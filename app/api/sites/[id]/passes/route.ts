/**
 * /api/sites/[id]/passes — Nexus: passes for guests, vendors, staff, short-term renters (lib/passes.ts, migration 248).
 * GET                                   → { settings, passes, locks, groups (this property's Brivo groups) }
 * POST { action: 'create', type, first_name, last_name, email, phone?, starts_at, ends_at, note? }  → Brivo emails the pass
 * POST { action: 'cancel', pass_id }
 * POST { action: 'settings', rules?, brivo_groups?, expired_guest_lock? }
 * POST { action: 'lock', lock_id, decision: 'approved'|'denied', note? }
 */
import { NextRequest, NextResponse } from 'next/server'
import { getCurrentUser } from '@/lib/current-user'
import { canManageSite } from '@/lib/site-manage'
import { getSiteBrivoToken, listBrivoGroups } from '@/lib/brivo'
import { cancelPass, createPass, decideLock, getGuestSettings, listLocks, listPasses, saveGuestSettings, type PassType } from '@/lib/passes'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

export async function GET(_req: NextRequest, { params }: { params: { id: string } }) {
  if (!(await canManageSite(params.id))) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  try {
    const [settings, passes, locks] = await Promise.all([getGuestSettings(params.id), listPasses(params.id), listLocks(params.id)])
    let groups: { id: string; name: string }[] = []
    try { const t = await getSiteBrivoToken(params.id); groups = await listBrivoGroups(t.token, t.apiKey, t.brivoSiteId) } catch { /* no Brivo here */ }
    // Hide the 2-per-unit groups from the picker — passes go in a property-wide group.
    groups = groups.filter((g) => !/\bunit\s*\d/i.test(g.name)).sort((a, b) => a.name.localeCompare(b.name))
    return NextResponse.json({ settings, passes, locks, groups })
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    return NextResponse.json({ error: /guest_passes|site_guest_settings|guest_locks/.test(msg) ? 'Passes need migration 248.' : msg }, { status: 500 })
  }
}

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  if (!(await canManageSite(params.id))) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const user = await getCurrentUser()
  const b = await req.json().catch(() => ({}))
  if (b.action === 'create') {
    const type = (['guest', 'vendor', 'staff', 'short_term'].includes(b.type) ? b.type : 'guest') as PassType
    const r = await createPass({
      siteId: params.id, type, firstName: String(b.first_name ?? ''), lastName: String(b.last_name ?? ''),
      email: b.email ?? null, phone: b.phone ?? null, startsAt: String(b.starts_at ?? ''), endsAt: String(b.ends_at ?? ''), note: b.note ?? null,
      host: { kind: 'staff', userId: user.id, name: user.name },
    })
    return NextResponse.json(r, { status: r.ok ? 200 : 400 })
  }
  if (b.action === 'cancel') {
    const r = await cancelPass(params.id, String(b.pass_id ?? ''), user.name)
    return NextResponse.json(r, { status: r.ok ? 200 : 400 })
  }
  if (b.action === 'settings') {
    const r = await saveGuestSettings(params.id, { rules: b.rules, brivo_groups: b.brivo_groups, expired_guest_lock: b.expired_guest_lock }, user.name)
    return r.error ? NextResponse.json(r, { status: 500 }) : NextResponse.json({ ok: true, settings: await getGuestSettings(params.id) })
  }
  if (b.action === 'lock' && (b.decision === 'approved' || b.decision === 'denied')) {
    const r = await decideLock(params.id, String(b.lock_id ?? ''), b.decision, user.name, b.note ?? null)
    return r.error ? NextResponse.json(r, { status: 500 }) : NextResponse.json({ ok: true })
  }
  return NextResponse.json({ error: 'Unknown action' }, { status: 400 })
}
