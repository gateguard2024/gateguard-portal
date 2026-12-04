/**
 * POST /api/inngest
 *
 * Inngest webhook endpoint — serves registered functions to the
 * Inngest platform (event routing, step execution, retries).
 *
 * Required env vars:
 *   INNGEST_EVENT_KEY   — from Inngest dashboard → Event Keys
 *   INNGEST_SIGNING_KEY — from Inngest dashboard → Signing Key
 *
 * Add to Vercel env: Settings → Environment Variables
 * Sign in at https://app.inngest.com → Create App → grab both keys.
 */

import { serve } from 'inngest/next'
import { inngest } from '@/inngest/client'
import { enrichProperty } from '@/inngest/functions/enrich-property'
import { syncMailboxes } from '@/inngest/functions/sync-mailboxes'
import { syncCalendars } from '@/inngest/functions/sync-calendars'
import { ingestManual } from '@/inngest/functions/ingest-manual'
import { fleetHealth } from '@/inngest/functions/fleet-health'
import { lexiMorningBrief } from '@/inngest/functions/lexi-morning-brief'
import { eventsAutoSend } from '@/inngest/functions/events-auto-send'
import { qboSync } from '@/inngest/functions/qbo-sync'
import { gateWatch } from '@/inngest/functions/gate-watch'
import { lexiEveningReview } from '@/inngest/functions/lexi-evening-review'
import { lexiExec, lexiExecBriefs } from '@/inngest/functions/lexi-exec'
import { brivoEventsSync } from '@/inngest/functions/brivo-events-sync'
import { gateReset } from '@/inngest/functions/gate-reset'
import { portalSummaries } from '@/inngest/functions/portal-summaries'
import { portalServiceUpdates } from '@/inngest/functions/portal-service-updates'
import { leadSequences } from '@/inngest/functions/lead-sequences'
import { ticketReminders } from '@/inngest/functions/ticket-reminders'

export const { GET, POST, PUT } = serve({
  client: inngest,
  functions: [enrichProperty, syncMailboxes, syncCalendars, ingestManual, fleetHealth, lexiMorningBrief, eventsAutoSend, qboSync, gateWatch, lexiEveningReview, lexiExec, lexiExecBriefs, leadSequences, brivoEventsSync, gateReset, portalSummaries, portalServiceUpdates, ticketReminders],
})

// Steps like the Brivo event sync run up to ~50 s each.
export const maxDuration = 300
