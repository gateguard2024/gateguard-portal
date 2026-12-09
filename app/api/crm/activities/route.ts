import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { getCurrentUser } from '@/lib/current-user'
import { resolveOrgScope } from '@/lib/org-scope'
import { opportunityInScope } from '@/lib/crm-scope'
import { syncActivityNow } from '@/lib/gcal-sync'

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
)

/**
 * GET /api/crm/activities
 * Returns upcoming + overdue activities across all opportunities.
 * Used by the CRM home page "Today's Activity" widget.
 *
 * Query params:
 *   limit  — max results (default 20)
 *   status — "open" | "completed" | "all" (default "open")
 */
export async function GET(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url)
    const limit = parseInt(searchParams.get('limit') ?? '20', 10)
    const status = searchParams.get('status') ?? 'open'

    let query = supabase
      .from('crm_activities')
      .select(`
        id,
        type,
        subject,
        body,
        due_at,
        completed_at,
        opportunity_id,
        opportunities ( name )
      `)
      .order('due_at', { ascending: true })
      .limit(limit)

    if (status === 'open') {
      query = query.is('completed_at', null)
    } else if (status === 'completed') {
      query = query.not('completed_at', 'is', null)
    }

    // Org isolation — non-corporate users only see activities on opportunities
    // within their downward subtree.
    const user = await getCurrentUser()
    const scope = await resolveOrgScope(user)
    if (!scope.all) {
      const { data: opps } = await supabase
        .from('opportunities')
        .select('id')
        .in('dealer_org_id', scope.ids.length ? scope.ids : ['00000000-0000-0000-0000-000000000000'])
      const oppIds = (opps ?? []).map(o => o.id)
      if (oppIds.length === 0) return NextResponse.json([])
      query = query.in('opportunity_id', oppIds)
    }

    const { data, error } = await query

    if (error) {
      console.error('[/api/crm/activities] Supabase error:', error)
      // If the table doesn't exist yet, return empty array gracefully
      if (error.code === '42P01') {
        return NextResponse.json([])
      }
      return NextResponse.json({ error: error.message, code: error.code }, { status: 500 })
    }

    const activities = (data || []).map((row: any) => ({
      id: row.id,
      type: row.type as 'call' | 'email' | 'meeting' | 'task' | 'note',
      subject: row.subject,
      body: row.body,
      due_at: row.due_at,
      completed_at: row.completed_at,
      opportunity_id: row.opportunity_id,
      opportunity_name: row.opportunities?.name ?? null,
    }))

    return NextResponse.json(activities)
  } catch (err) {
    console.error('[/api/crm/activities] Unexpected error:', err)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

/**
 * POST /api/crm/activities
 * Creates a new activity not tied to a specific opportunity (standalone tasks/reminders).
 */
export async function POST(req: NextRequest) {
  try {
    const body = await req.json()
    const { type, subject, body: activityBody, due_at, opportunity_id } = body

    if (!type || !subject) {
      return NextResponse.json({ error: 'type and subject are required' }, { status: 400 })
    }

    const user = await getCurrentUser()

    // Guard: an activity may only be attached to an opportunity in the caller's scope.
    if (opportunity_id && !(await opportunityInScope(String(opportunity_id)))) {
      return NextResponse.json({ error: 'Not found' }, { status: 404 })
    }

    const { data, error } = await supabase
      .from('crm_activities')
      .insert({
        type,
        subject,
        body: activityBody ?? null,
        due_at: due_at ?? null,
        opportunity_id: opportunity_id ?? null,
        created_by: user.id,          // so a dated meeting / call lands on THEIR Google Calendar
        created_by_name: user.name,
      })
      .select()
      .single()

    if (error) {
      console.error('[/api/crm/activities POST] Supabase error:', error)
      return NextResponse.json({ error: error.message }, { status: 500 })
    }

    if (data?.id && data.due_at) await syncActivityNow(data.id)
    return NextResponse.json(data, { status: 201 })
  } catch (err) {
    console.error('[/api/crm/activities POST] Unexpected error:', err)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
