/** Who may manage a property's people and passes in Nexus: corporate, or an admin of a dealer org on it. */
import { createServiceClient } from '@/lib/supabase'
import { getCurrentUser } from '@/lib/current-user'
import { resolveOrgScope } from '@/lib/org-scope'
import { normalizeRole } from '@/lib/permissions'

export async function canManageSite(siteId: string): Promise<boolean> {
  const user = await getCurrentUser()
  if (!user.isCorporate && normalizeRole(user.role) !== 'admin') return false
  const scope = await resolveOrgScope(user)
  if (scope.all) return true
  const { data } = await createServiceClient().from('sites').select('master_dealer_id, install_dealer_id, service_dealer_id, org_id').eq('id', siteId).maybeSingle()
  if (!data) return false
  return [data.master_dealer_id, data.install_dealer_id, data.service_dealer_id, data.org_id].some((o) => o && scope.ids.includes(o))
}
