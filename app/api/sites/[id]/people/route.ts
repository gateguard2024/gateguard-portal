/** /api/sites/[id]/people — Nexus staff door to lib/people-api.ts (same code as the property portal's /api/portal/[slug]/people). */
import { NextRequest, NextResponse } from 'next/server'
import { getCurrentUser } from '@/lib/current-user'
import { canManageSite } from '@/lib/site-manage'
import { peopleGET, peoplePOST } from '@/lib/people-api'

export const dynamic = 'force-dynamic'
export const maxDuration = 120

export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  if (!(await canManageSite(params.id))) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  return peopleGET(params.id, req.nextUrl.searchParams)
}

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  if (!(await canManageSite(params.id))) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const user = await getCurrentUser()
  return peoplePOST(params.id, await req.json().catch(() => ({})), { id: user.id, name: user.name }, req.nextUrl.origin)
}
