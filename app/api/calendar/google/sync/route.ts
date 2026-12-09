import { NextResponse } from 'next/server'
import { getCurrentUser } from '@/lib/current-user'
import { syncUserCalendar } from '@/lib/gcal-sync'

export const dynamic = 'force-dynamic'

// POST /api/calendar/google/sync — bidirectional sync for the current user.
// PULL Google events → gcal_events; PUSH my tasks, jobs, deal/lead steps and calendar events → Google (lib/gcal-sync.ts).
export async function POST() {
  try {
    const user = await getCurrentUser()
    const r = await syncUserCalendar(user.id)
    if (!r.ok) {
      const status = r.error === 'not connected' ? 400 : 401
      const error = r.error === 'not connected' ? 'Connect Google Calendar first.' : r.error ?? 'sync failed'
      return NextResponse.json({ error, diagnostics: r.diagnostics }, { status })
    }
    // A plain sentence for the screen: what went over, and the first few things Google refused.
    const message = r.push_errors
      ? `Synced, but ${r.push_errors} item${r.push_errors === 1 ? '' : 's'} didn’t reach Google: ${r.errors.slice(0, 3).join(' · ')}`
      : `Calendar synced — ${r.pushed} item${r.pushed === 1 ? '' : 's'} sent to Google${r.removed ? `, ${r.removed} removed` : ''}.`
    return NextResponse.json({
      success: true, message, pulled: r.pulled, pull_errors: r.pull_errors,
      pushed: r.pushed, removed: r.removed, push_errors: r.push_errors, errors: r.errors, synced_at: new Date().toISOString(), diagnostics: r.diagnostics,
    })
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : 'Unknown error' }, { status: 500 })
  }
}
