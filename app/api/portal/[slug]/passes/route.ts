/**
 * /api/portal/[slug]/passes — property portal (Manager) door to lib/passes-api.ts: the SAME code Nexus uses.
 * Needs the portal code AND a signed-in manager (personal PIN) — people's contact details and every change
 * are tied to a named person. Actions are logged under the manager's name.
 */
import { NextRequest, NextResponse } from 'next/server'
import { verifyPortal } from '@/lib/portal-auth'
import { getPortalManager } from '@/lib/portal-manager'
import { passesGET, passesPOST } from '@/lib/passes-api'

export const dynamic = 'force-dynamic'
export const maxDuration = 120

async function gate(req: NextRequest, slug: string) {
  const v = await verifyPortal(req, slug)
  if (!v.ok) return { res: NextResponse.json({ error: v.error }, { status: v.status }) }
  if (!v.portal.site_id) return { res: NextResponse.json({ error: 'This portal isn’t linked to a property.' }, { status: 400 }) }
  const m = await getPortalManager(req, slug)
  if (!m) return { res: NextResponse.json({ error: 'Sign in with your personal PIN to manage residents.', need_manager: true }, { status: 401 }) }
  return { siteId: v.portal.site_id as string, manager: m }
}

export async function GET(req: NextRequest, { params }: { params: { slug: string } }) {
  const g = await gate(req, params.slug)
  if ('res' in g) return g.res
  return passesGET(g.siteId, req.nextUrl.searchParams)
}

export async function POST(req: NextRequest, { params }: { params: { slug: string } }) {
  const g = await gate(req, params.slug)
  if ('res' in g) return g.res
  return passesPOST(g.siteId, await req.json().catch(() => ({})), { id: `pm:${g.manager.id}`, name: g.manager.name }, req.nextUrl.origin)
}
