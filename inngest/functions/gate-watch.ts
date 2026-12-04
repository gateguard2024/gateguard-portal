// Gate Watch — checks the gates that are due (lib/gate-watch.ts).
//
// Runs ONLY when a gate is due: every check books that gate's next check as an
// Inngest event at the exact time ("gate-watch/due" with ts), so a closed gate
// wakes this up once every 30–60 min instead of every minute. The follow-up looks
// (recheck at the limit, +1 min, closed-confirm) are still exact to the minute.
// A safety sweep every 30 min checks anything overdue and re-books the next 35 min,
// in case a booking was lost. "gate-watch/run" = an immediate pass.
// No step.run wrappers on purpose: each wake-up counts as ONE Inngest execution.
import { inngest } from '@/inngest/client'
import { runDueGates, bookGateChecks, bookUpcomingGateChecks } from '@/lib/gate-watch'

export const gateWatch = inngest.createFunction(
  {
    id: 'nexus-gate-watch',
    name: 'Nexus: Gate Watch (gate left open)',
    retries: 0,                       // the sweep is the retry
    concurrency: { limit: 1 },
    timeouts: { finish: '120s' },
    triggers: [{ cron: '*/30 * * * *' }, { event: 'gate-watch/due' }, { event: 'gate-watch/run' }],
  },
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  async ({ event }: any) => {
    const r = await runDueGates(40)
    if (r.errors.length) console.error('[gate-watch]', r.errors.slice(0, 10))
    // Book the next check for every gate this pass touched; the sweep also books what's coming up.
    const booked = await bookGateChecks(r.ids)
    const sweep = event?.name === 'inngest/scheduled.timer' || event?.name === 'gate-watch/run' ? await bookUpcomingGateChecks(35) : 0
    const { ids, ...rest } = r
    return { ...rest, gates: ids.length, booked, sweep }
  },
)
