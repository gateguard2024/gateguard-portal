/**
 * Resident app (Nexus Resident, iOS/Android) — who is calling and what they may open.
 *
 * The app sends its Clerk session token as `Authorization: Bearer …`; clerkMiddleware
 * lets /api/mobile/* through without a redirect and each route calls getMobileCaller().
 * Access comes ONLY from resident_app_access (matched on a VERIFIED login email) and is
 * re-checked on every open, plus a live Brivo check that the person isn't suspended.
 */
import { auth, clerkClient } from '@clerk/nextjs/server'
import { createServiceClient } from '@/lib/supabase'
import { getBrivoUser, getSiteBrivoToken, listBrivoDoors, type BrivoDoor } from '@/lib/brivo'

export interface MobileCaller {
  userId: string
  name: string
  emails: string[]                       // verified, lowercase
  meta: Record<string, unknown>
}

export interface AccessRow {
  id: string
  site_id: string
  email: string
  first_name: string | null
  last_name: string | null
  unit_number: string | null
  brivo_user_id: string | null
  clerk_user_id: string | null
  person_type?: string | null
}

export const db = () => createServiceClient()

export async function getMobileCaller(): Promise<MobileCaller | null> {
  const { userId } = await auth()
  if (!userId) return null
  const clerk = await clerkClient()
  const user = await clerk.users.getUser(userId)
  const emails = user.emailAddresses
    .filter(e => e.verification?.status === 'verified')
    .map(e => e.emailAddress.toLowerCase())
  const name = [user.firstName, user.lastName].filter(Boolean).join(' ')
  return { userId, name, emails, meta: (user.publicMetadata ?? {}) as Record<string, unknown> }
}

/**
 * Active access rows for these emails, with every "has this person left?" rule applied.
 * Used by the app (every call) and by guest passes (a pass dies with its host's access).
 */
export async function activeAccessRows(emails: string[], siteId?: string): Promise<AccessRow[]> {
  if (emails.length === 0) return []
  let q = db().from('resident_app_access').select('*').in('email', emails).eq('active', true)
  if (siteId) q = q.eq('site_id', siteId)
  const { data, error } = await q
  if (error) throw new Error(`resident_app_access lookup failed: ${error.message}`)
  // Vendor / staff passes end on their own (migration 249 ends_at).
  const now = Date.now()
  let rows = ((data ?? []) as (AccessRow & { ends_at?: string | null })[]).filter(r => !r.ends_at || new Date(r.ends_at).getTime() > now)
  // Gone from the property = no key (decided 2026-11-16): the property's people list says they left
  // (removed in Brivo / CSV), or their lease ended more than 72 hours ago. Checked on every call — no timer.
  if (rows.length) {
    const { data: people } = await db().from('residents').select('site_id, email, active, ends_on, source')
      .in('site_id', Array.from(new Set(rows.map(r => r.site_id)))).in('email', emails)
    if (people?.length) {
      const graceMs = 72 * 3600_000
      const ok = (p: { active: boolean; ends_on: string | null }) => p.active && (!p.ends_on || new Date(`${p.ends_on}T23:59:59Z`).getTime() + graceMs > now)
      rows = rows.filter(r => {
        const all = people.filter(p => p.site_id === r.site_id && String(p.email ?? '').toLowerCase() === r.email)
        // Brivo is the property's list of who lives here: when they're on it, it decides (a leftover
        // move-in row must not keep a moved-out resident's key alive).
        const brivo = all.filter(p => p.source === 'brivo')
        const mine = brivo.length ? brivo : all
        return mine.length === 0 || mine.some(ok) // not on any list (move-in only) = keep
      })
    }
  }
  return rows
}

/** Active access rows for this caller (by verified email). Links clerk_user_id on first use. */
export async function getAccessRows(caller: MobileCaller): Promise<AccessRow[]> {
  const rows = await activeAccessRows(caller.emails)
  const toLink = rows.filter(r => r.clerk_user_id !== caller.userId).map(r => r.id)
  if (toLink.length) {
    await db().from('resident_app_access')
      .update({ clerk_user_id: caller.userId, updated_at: new Date().toISOString() })
      .in('id', toLink)
  }
  return rows
}

/**
 * Mark a brand-new Clerk account as a resident so the staff portal treats it as
 * powerless (see lib/current-user.ts). Staff/dealer accounts (already have a role
 * or org tier) are never touched — they can use the app too if they have access rows.
 */
export async function tagResidentIfNew(caller: MobileCaller): Promise<void> {
  if (caller.meta.role || caller.meta.org_tier) return
  const clerk = await clerkClient()
  await clerk.users.updateUserMetadata(caller.userId, { publicMetadata: { role: 'resident' } })
}

/** Is this person currently allowed in, per Brivo? null brivo_user_id = no Brivo check. */
export async function brivoStatus(row: AccessRow, brivo: { token: string; apiKey: string }): Promise<'active' | 'paused'> {
  if (!row.brivo_user_id) return 'active'
  const u = await getBrivoUser(brivo.token, brivo.apiKey, row.brivo_user_id)
  return u?.suspended === true ? 'paused' : 'active'
}

export async function siteDoors(siteId: string): Promise<{ brivo: { token: string; apiKey: string }; doors: BrivoDoor[] }> {
  const { token, apiKey, brivoSiteId } = await getSiteBrivoToken(siteId)
  const doors = await listBrivoDoors(token, apiKey, brivoSiteId)
  return { brivo: { token, apiKey }, doors }
}

export async function logOpen(entry: {
  site_id: string; access_id?: string | null; clerk_user_id: string
  door_id: string; door_name?: string | null; result: 'opened' | 'denied' | 'error'; detail?: string | null
}): Promise<void> {
  const { error } = await db().from('resident_door_opens').insert(entry)
  if (error) console.error('[mobile] could not log door open', error.message)
}

export interface AppDoor {
  /** Opening id (site_openings) — what the app shows and sends back to open. */
  door_id: string
  door_name: string
  kind: string
  /** The Brivo door this opening fires (first one linked). null = nothing the app can open yet. */
  brivo_door_id: string | null
  camera_ids: string[]
  guest_entrance: boolean
  sort_order: number
  /** User types allowed to see/open it (migration 250). */
  app_types: string[]
  /** Camera in the app (migration 251): null = automatic, 'none', or a camera key. */
  app_camera: string | null
}

/**
 * Openings residents may see and open at a site (site_openings + migration 245 switches).
 * Secure default: none until staff switch them on in Systems → Setup → Openings.
 */
export async function appDoors(siteId: string, personType?: string): Promise<AppDoor[]> {
  const { data, error } = await db().from('site_openings')
    .select('*')
    .eq('site_id', siteId).eq('active', true).eq('in_resident_app', true)
    .order('sort')
  if (error) { console.error('[mobile] app openings', siteId, error.message); return [] }
  return (data ?? []).map((o) => ({
    door_id: String(o.id),
    door_name: String(o.name ?? 'Door'),
    kind: String(o.kind ?? 'door'),
    brivo_door_id: Array.isArray(o.brivo_door_ids) && o.brivo_door_ids.length ? String(o.brivo_door_ids[0]) : null,
    camera_ids: Array.isArray(o.camera_ids) ? o.camera_ids.map(String) : [],
    guest_entrance: o.guest_entrance === true,
    sort_order: Number(o.sort ?? 0),
    app_types: Array.isArray(o.app_types) ? o.app_types.map(String) : ['resident', 'household', 'staff', 'vendor', 'short_term'],
    app_camera: typeof o.app_camera === 'string' && o.app_camera ? o.app_camera : null,
  })).filter((d) => !personType || d.app_types.includes(personType))
}

/** The signed-in person's user type at a site: their app access row (vendor/staff passes), else the
 *  property's people list, else resident. Decides which doors they get (migration 250). */
export async function personTypeAt(row: { site_id: string; email: string; person_type?: string | null }): Promise<string> {
  if (row.person_type) return row.person_type
  const { data } = await db().from('residents').select('person_type').eq('site_id', row.site_id).eq('email', row.email).eq('active', true).limit(1).maybeSingle()
  const t = data?.person_type as string | undefined
  return t && ['resident', 'household', 'staff', 'vendor', 'short_term'].includes(t) ? t : 'resident'
}
