/**
 * lib/access-changes.ts — the permanent log of every change to a person's access (migration 254).
 * Evidence for disputes and court ("the property revoked my access"): who changed what, when,
 * and from where. Rows are only ever added. Logging never blocks or breaks the change itself.
 */
import { createServiceClient } from '@/lib/supabase'

export type AccessSource = 'nexus' | 'property_portal' | 'app' | 'brivo_sync' | 'system'

export interface AccessChange {
  site_id: string
  person_id?: string | null
  email?: string | null
  brivo_user_id?: string | null
  person_name?: string | null
  change: string
  detail?: string | null
  before?: unknown
  after?: unknown
  source: AccessSource
  actor_id?: string | null
  actor_name?: string | null
}

/** Property managers come through the portal as `pm:<id>`; everyone else in the staff portal is Nexus. */
export const sourceOf = (actorId?: string | null): AccessSource => (String(actorId ?? '').startsWith('pm:') ? 'property_portal' : 'nexus')

export async function logAccessChanges(rows: AccessChange[]): Promise<void> {
  if (!rows.length) return
  try {
    const clean = rows.map((r) => ({
      ...r,
      email: r.email ? r.email.trim().toLowerCase() : null,
      before: r.before ?? null,
      after: r.after ?? null,
    }))
    for (let i = 0; i < clean.length; i += 500) {
      const { error } = await createServiceClient().from('access_changes').insert(clean.slice(i, i + 500))
      if (error) { console.error('[access-changes]', error.message); return } // e.g. migration 254 not run yet
    }
  } catch (e) {
    console.error('[access-changes]', e instanceof Error ? e.message : e)
  }
}

export const logAccessChange = (r: AccessChange) => logAccessChanges([r])
