/**
 * GET /api/sites/[id]/app-activity?days=7 — GateGuard app + guest pass activity (lib/app-activity.ts). Staff only.
 */
import { NextRequest, NextResponse } from 'next/server'
import { canManageSite } from '@/lib/site-manage'
import { appActivity, appActivityText } from '@/lib/app-activity'

export const dynamic = 'force-dynamic'

export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  if (!(await canManageSite(params.id))) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const days = Number(req.nextUrl.searchParams.get('days')) || 7
  const rows = await appActivity(params.id, { days })
  return NextResponse.json({ rows: rows.map((r) => ({ ...r, text: appActivityText(r) })), days })
}
