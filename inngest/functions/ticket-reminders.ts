// Morning "still open" reminders — every day 7:00 ET, one email per person with their
// open tickets a day old or more (not on hold / waiting on parts). lib/ticket-reminders.ts.
import { inngest } from '@/inngest/client'
import { sendTicketReminders } from '@/lib/ticket-reminders'

export const ticketReminders = inngest.createFunction(
  {
    id: 'nexus-ticket-reminders',
    name: 'Nexus: Morning open-ticket reminders',
    retries: 1,                       // safe: the email batch has a per-day idempotency key
    timeouts: { finish: '120s' },
    triggers: [{ cron: 'TZ=America/New_York 0 7 * * *' }, { event: 'tickets/reminders.send' }],
  },
  async () => {
    const r = await sendTicketReminders(new Date())
    if (r.errors.length) console.error('[ticket-reminders]', r.errors.slice(0, 10))
    return r
  },
)
