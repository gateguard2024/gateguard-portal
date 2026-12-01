/**
 * /api/pass/[token] — GateGuard guest / short-term link pass (no Brivo pass, decided 2026-12-01).
 * GET  → what the pass page shows (property, dates, state, doors)
 * POST { opening_id } → open that door (re-checks the pass and its dates every time)
 * Public: the 64-hex token is the credential (middleware bypass).
 */
import { NextRequest, NextResponse } from 'next/server'
import { openWithPass, passView } from '@/lib/passes'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

export async function GET(_req: NextRequest, { params }: { params: { token: string } }) {
  const v = await passView(params.token)
  return v ? NextResponse.json(v, { headers: { 'Cache-Control': 'no-store' } }) : NextResponse.json({ error: 'This pass isn’t valid.' }, { status: 404 })
}

export async function POST(req: NextRequest, { params }: { params: { token: string } }) {
  const b = await req.json().catch(() => ({}))
  const r = await openWithPass(params.token, String(b.opening_id ?? ''))
  return NextResponse.json(r, { status: r.ok ? 200 : 403 })
}
