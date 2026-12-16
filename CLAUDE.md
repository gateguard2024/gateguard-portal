# GateGuard Portal — Claude Context (Active Reference)

> Last updated: July 2026 (session 16). Full sprint history, /tech docs, SARA Plus intel → CLAUDE.archive.md

> **⚠️ BRANCH MODEL (updated July 2026):** ALL development happens on `beta`. Commit and `git push origin beta` only — never push to `main`, never cherry-pick to main. Russel promotes `beta` → production himself through **Vercel** (Promote deployment). To work: `git checkout beta`.

---

## STANDING INSTRUCTIONS — Run Every Session

1. **Update PE Investor One-Sheet** at `/Users/russelfeldman/Desktop/Claude/GateGuard_PE_Investor_OneSheet.md` — check Traction section for new CRM numbers.
2. **EOS Language** — Rocks (quarterly), Scorecard (weekly), Issues (IDS), To-Dos, L10 (Fridays 6am with Nicole Gagliardi).
3. **Git rule (updated July 2026)** — ALL work on `beta`; `git push origin beta` ONLY. Russel promotes to prod via Vercel. Never push to `main` or cherry-pick to main. (Sandbox can't push/authenticate — always hand Russel the exact `git add … && git commit … && git push origin beta` command to run on his Mac.)
4. **🔒 Systems "Setup & keys" is CORPORATE-ONLY.** The Site Systems credential vault (Brivo / Eagle Eye / UniFi / Shelly keys + connect/OAuth) may only be viewed, set, tested, or deleted by users in the **Gate Guard Corporate** org (`user.isCorporate` = `org_tier === 'corporate'`). Enforced server-side in `app/api/sites/[id]/integrations` (`canManageSite`), `app/api/eagle-eye/connect` + `/callback`, `app/api/unifi/cloud/sites`. UI gate: the ⚙ Setup & keys button + `SiteConnections` render only when `isCorporate`. **Never loosen this** — dealers/techs may *operate* systems (`canOperate`) but never see or edit the keys. Any new system-credential endpoint MUST start with `if (!user.isCorporate) return 403`.

---

## INTEGRATION GOTCHAS (hard-won)

- **Brivo remote unlock = `POST /v1/api/access-points/{id}/activate`, NOT `/unlock`.** `/unlock` (`RequestUnlockAccessPoint`) opens the door *on behalf of a card holder* and REQUIRES a `credentialValue` in the body — without it Brivo returns `403 "Invalid user"`. For an operator/admin "open gate" button use **`/activate`** ("Access Point Activation" — *"Unlocks an Access Point at the Administrator's request"*): no body, no credentialValue. Requirements: the Brivo admin account has unlock permission AND the door has **"Control From Browser" checked** in Brivo's Account Config Tool (per-door). `unlockBrivoDoor()` in `lib/brivo.ts` uses `/activate`. Confirmed working July 2026. (The "Enable Remote Access" account toggle just grants the dealer Support-Administrator access — NOT the fix.)
- **Brivo auth = `grant_type: password`** with the site's stored Brivo username/password (`getSiteBrivoToken`). Reads (doors/users/events) work with any admin.
- **Shelly relay timer:** `controlSiteShellyRelay(site, device, ch, on, timerSec)` — the timer flips it back after N s. Gate *pulse* = `on: true` + 1–10 s; *power-cycle* = `on: false` + N s. (Lexi had these swapped until Nov 2026.)
- **QuickBooks (corporate only) — Admin → QuickBooks.** Engine = `lib/qbo-sync.ts` (`runSync`), reports = `lib/qbo-reports.ts`, page = `components/nexus/quickbooks/QuickBooksPage.tsx`, Inngest `qbo-sync` every 15 min + on `qbo/changed` (Intuit webhook) / `qbo/sync.now` (mark-paid, Stripe). Nexus → QB: invoices (on/after `qbo_settings.sync_start_date`, only while auto-sync on or "Sync now"), payments (only `amount_paid − qb_paid_amount`), voids, approved dealer commissions → vendor bills. QB → Nexus: always (CDC): paid/void/deleted invoices, QB-made invoices for LINKED customers, bills paid. Rules: `qb_paid_amount` = what QuickBooks actually has (never set it from Nexus's amount or a pending payment is lost); a failed customer lookup must NOT create (duplicate); minorversion 75; **upsert can't target a PARTIAL unique index** (`invoices_qb_invoice_id_uniq`) → insert + treat 23505 as "already there". Reads are metered by Intuit → reports cached 30 min in `qbo_report_cache`. Tests: run10 (55) with a fake QuickBooks API.
- **Cameras = Eagle Eye + Gate Guard Edge (Jetson + Frigate).** One API: `GET /api/sites/[id]/video?view=cameras|events|timeline|pass` (canOperate 'cameras'). **Video never flows through Nexus for Edge** — the browser streams straight from the device (go2rtc MSE live, Frigate HLS `/vod`, snapshots, clip.mp4) with a short-lived HMAC **pass** minted by `lib/edge.ts` (`gg1.<payload>.<sig>`, 15 min, per user/site/device). Device contract: `docs/edge/EDGE_API.md`. Edge login (address/device id/pass secret) lives in the site vault as vendor `edge` (corporate-only Setup & keys). The old Eagle Eye routes (`/api/eagle-eye/preview|clip|events|cameras`, portal camera pages) are unchanged and still used — don't break them. UI: `components/nexus/systems/cameras/` (wall, Viewer with timeline, event search); falls back to the plain Eagle Eye wall if `/video` fails. Tests: run11 (25 API) + cam.py (28 UI). Step 2 (AI: gate left open, tailgating → Faults/text/Lexi) uses the device webhook in the contract §5.
- **Gate Watch (AI gate-left-open) lives in Nexus now — NOT dispatch/ggsoc.** Engine `lib/gate-ai.ts` (crop + enlarge the gate outline from the full-res frame → free edge-fingerprint match against pictures of THIS gate open/closed → Claude Haiku with those pictures → Sonnet if unsure) + `lib/gate-watch.ts` (state machine: 2 agreeing readings to change state, `unclear` never changes state, open ≥ `threshold_sec` → `incidents` Fault (category gate, cause stuck_open, source ai) + `site_events` + Twilio text; closes → Fault resolved). Inngest `nexus-gate-watch` runs ONLY when a gate is due (Dec 4 2026 — was every minute, ~86k runs/month): each check books the gate's next look as event `gate-watch/due` with `ts` = `next_check_at` (`bookGateChecks`, id `gw-<gate>-<time>` so a double booking sends once; the gates API books after save / teach / Check now / feedback) + a 30-min safety sweep (`bookUpcomingGateChecks`); no step.run wrappers so each wake-up = 1 execution. Picks gates by `next_check_at` (**schedule decided Nov 3 2026, `nextCheckAt`:** closed → every 30 min after its last check; a check sees it open → ONE recheck at limit + 1 min (6 min for 5); recheck closed → back to 30 min, recheck open → alert; vehicle in the gate at the recheck → +1 min; left open/ticketed → every 30 min, a "closed" reading confirmed 1 min later; unsure → 5 min. **Check now** settles on one ≥80% reading (repair reset) and returns `why` it didn't alert). **Open ≥ 5 min → service request** in `wo_requests` (Operations → Requests; `area` = gate label, priority high) via `ensureServiceRequest`. **While that ticket is open** (request new/acknowledged, or converted to a work order not yet completed — `openGateTicket`) the gate makes no new ticket and sends NO left-open alerts (no Fault/text/email): it goes `left_open` quietly (pill "ticket open", checked every 30 min). Completing the WO / closing the request re-arms it. **Right / Wrong:** each decided reading on the Gate Watch list asks "Right? Yes / No" — Yes (`confirm`) saves the close-up as a `confirmed` example, No (`feedback`) saves it as the other state + fixes state/Fault; one answer per reading; logged as `site_events` `gate_ai_feedback` → "Right N of M times (30 days)". Examples capped at 8 per state (`pruneRefs`). **Send test email** (setup, `test_alert`) sends a real [Test] email to info@ + the gate's emails, writes nothing. Tests: gw/t.ts 45 (schedule), t4.ts 15 (held open → Fault + email + one request, quiet while ticketed, re-arm after WO), t5.ts (email). Tables migration 210 (`gate_watches`, `gate_watch_refs`, `gate_watch_checks`). API `/api/sites/[id]/gates` (view = cameras permission; setup = corporate or dealer admin). UI `components/nexus/systems/GateWatch.tsx` in Doors & gates. Uses `sharp` (added to package.json). **Who gets alerts (252, Dec 4 2026):** one list per property, `gate_alert_contacts` (name, email, phone, `send_email`, `send_text`, `send_closed` = also the closed-again message, `all_gates` incl. future gates, or `gate_ids`). Card `components/nexus/systems/GateAlertContacts.tsx` under the gate list (grid: person × Email / Text / Closed msg / All gates / each gate, Send test per person); **only Gate Guard admins edit it** (`alertAdmin` in the gates API: corporate + role admin), gate-setup users see it read-only. Engine `recipientsFor(g, 'open'|'closed'|'test')` in lib/gate-watch.ts; `info@gateguard.co` always added (`GATE_ALWAYS_EMAIL`). 252 copies the old per-gate `notify_emails` / `notify_phones` in once; after that they're ignored (gate setup shows who gets that gate's alerts instead of the old fields; before 252 the old fields + lists still work). **Pictures:** `grabFrame` reads a frame off Eagle Eye's LIVE feed (main multipart, then preview) — `liveImage.jpeg` is a stored still that can be hours old, so it's only a last resort flagged `stale`; scheduled checks skip stale frames and Teach refuses them. Setup can also **upload** pictures (outline + teach, `teach` action takes `image` base64) — must be the whole view from that camera so the outline lines up. **Up / down (216):** gate count = gates with Gate Watch ON. **Down** = stuck open (from the alert / `left_open` until a confirmed close), logged in `gate_downtime` by `recordDowntime` (called in `checkAndApply`, the feedback action, and the runner after 10 missed frames → `blind`). **Blind time is NOT down** — it's shown separately and left out of up %. `gateUptime(gates, 30)` → per gate `up_pct` (down ÷ (time since Gate Watch was turned on − blind)), `down_count`, `avg_down_ms`; GET `/api/sites/[id]/gates` returns `summary` (watched/down/blind/up_pct/avg) → Gate Watch card header + the Systems **Gates** tile in `SiteCommand` (falls back to the Brivo Doors & gates tile when no gate is watched). Counting starts at go-live (no history before 216). Tests: gw/t6.ts 11, hub gw.py 22 + gwtile.py. The old dispatch `/api/webhooks/gate-alarm` → site_events path is legacy — turn off dispatch's gate-monitor cron so alerts don't double.
- **Executive Lexi (Nov 4 2026) — Russel only.** `lib/lexi/exec.ts`: `isExec(u)` = corporate + email in `LEXI_EXEC_EMAILS` (default `rfeldman@gateguard.co`; never the dev `system` user). For him the chat (`app/api/lexi/chat`) adds `EXEC_PROMPT` (VP-level: industry, competitors, unit economics, EOS — Rocks/Scorecard/Issues IDS/To-Dos, L10 Fridays 6am with Nicole) + his track record, 9 rounds, and 6 tools: `company_pulse`, `eos_snapshot` (migration 010 EOS tables, org = `user.org_id ?? 000…001` like `/api/eos/*`), `market_research` (Serper news, Tavily fallback — same keys as ARIA), `market_watch`, `propose_plan`, `list_plans`. **90% rule enforced server-side** in `savePlan` (<90 or no evidence → refused, near-duplicates refused). Plans wait in `lexi_plans` → "Waiting on your OK" (`components/nexus/lexi/ExecPlans.tsx` on the Lexi page; `/api/lexi/plans`): Approve claims the row then creates its actions (EOS Rock this quarter `Q4-2026` format, Issue, EOS To-Do, task via `create_todo`); Change (note required) goes back to Lexi; No keeps the reason (she learns from it); approved plans past due ask Worked/Partly/Didn't → hit rate. Inngest `nexus-lexi-exec`: weekdays 5:41am ET market scan + up to 3 daily plans; every 2 h 8am–6pm ET `checkSignals` (stalled deal ≥ `LEXI_EXEC_BIG_DEAL` $15K, high/critical incident, urgent late job → one focused run, max 4/day, seen keys in `user_settings.lexi_exec_state`). **Builds EOS as we go:** `eos_update` tool saves V/TO fields, Rocks, Scorecard (add / goal / record), Issues, EOS To-Dos the moment he says them, each with a signed Undo (EOS tables are in `ORG_COL` in `lib/assistant-executor.ts` so `/api/assistant/revert` can undo them); `eos_snapshot` returns `gaps` and every brief ends with 1–2 questions to fill them. **Auto Scorecard (218):** first look seeds 10 measurables (`auto_key`: new_leads, deals_won, won_value, pipeline_added, proposals_sent, jobs_done, jobs_old, gates_down, cash, ar_90; goals "TBD" until he gives them); Mondays the daily run writes last week's numbers (`fillScorecard`). **Briefs:** Inngest `nexus-lexi-exec-briefs` weekdays 8:00 / 12:00 / 17:00 ET → `runExecBrief` (Sonnet; since-last-brief changes + numbers + week-so-far Scorecard + EOS + plans + market) saved as a Lexi chat (user line + brief, so he can answer it) and emailed with "Answer Lexi" → `/?tab=lexi&conv=<id>` (LexiSurface opens it); once per slot per day (`lexi_exec_state.briefs`); "Brief me now" on the plans card (`/api/lexi/plans` action `brief`, no email). He no longer gets the 6:30 generic brief email. **Active, six workstreams (219):** `lib/lexi/workstreams.ts` digests — `sales` (companyPulse), `upsell` (each active site: missing Gate Watch / portal / PM service plan / cameras / package room, biggest first), `collections` (late `invoices` by age + who to call first + QuickBooks AgedReceivables), `dealers` (stuck in onboarding / quoting-not-closing / quiet / most active), `nexus` (usage by area, corporate vs dealer, never opened in 30 days + her product notes), `fleet` (Gate Watch down/blind/not checked, downtime periods, Right/Wrong accuracy, low-confidence gates, cameras offline, sites with Edge — never reads vendor creds). Chat tools `workstream` + `my_work`; daily strategist gets all six + may change up to 6 work items (signal runs can't); morning + evening briefs include them and a "What I'm working on" section; plans carry `workstream`. Plans card shows "What I'm working on". Tests: lx/t.ts 36 (engine), lx/t2.ts 28 (EOS + Scorecard + briefs), lx/t3.ts 24 (workstreams), lx/tc.ts 10 (chat wiring), hub xp.py 16 (UI), lexiui conv.py 3.
- **Nexus Mail (Nov 5 2026) = live two-way Gmail.** Engine `lib/mail-fetch.ts`: first run = full sync (30 days Inbox+Sent+Starred, ≤400, with Gmail labels); after that Gmail **history** from `message_channels.gmail_history_id` (new mail, read/unread, archive, star, trash, deletes; 404 → full again). Thread list fields are derived from message labels in `recomputeThread` (unread = inbound w/o read_at, archived = no INBOX, starred, trashed, bulk = newsletters via List-Unsubscribe / CATEGORY_* / no-reply). Inngest `nexus-sync-mailboxes` every 5 minutes since Dec 8 2026 (was every minute — Inngest quota), ONE step for all mailboxes (concurrency 1, skips a mailbox the browser synced <30 s ago); the screen also syncs on open/focus/45 s and reloads the list every 15 s. Actions `PATCH /api/nexus/messages/threads/[id]` `{action: read|unread|archive|inbox|star|unstar|trash|untrash|snooze|unsnooze}` change our copy AND Gmail (`gmailThreadAction`, needs scope `gmail.modify` — old logins have readonly → `gmail.needs_reconnect`, UI asks to reconnect once). Replies send with Gmail `threadId` + `In-Reply-To`/`References` (from `messages.rfc_message_id`), "Re: <subject>", reply all, cc/bcc, files ≤2.5 MB (Vercel 4.5 MB body cap). List `GET /api/nexus/messages/threads?folder=inbox|other|needs_reply|unread|starred|snoozed|sent|linked|archived|trash&q=&before=` (newest first, light rows, counts) — NEVER load every message body for the list again (the old route hit the 1,000-row cap and dropped the NEWEST mail). Thread `GET /threads/[id]` (cid: images → `/api/nexus/messages/attachment`; non-image/PDF files always download, sandbox CSP). `/context` = deal, customer, properties, open jobs, unpaid invoices (dealers only see sites they're on). `/ai` = Lexi summary (Haiku) / draft (Sonnet). OAuth state is HMAC-signed (`lib/oauth-state.ts`). A dropped Google login is saved in `message_channels.last_error` → red "Reconnect Gmail". Google ends logins every 7 days while the OAuth app is in **Testing** — publish it. UI `components/nexus/mail/` (MailApp, MailReader, MailComposer, MailContext, MailSettings); `MessagesShell` just wraps MailApp; My Day opens it full screen and its Messages card shows the real Priority inbox. Unique indexes stop duplicate rows (insert + 23505 = already there). Tests: mail/t1.ts 60 (fake Gmail), hub mail.py 40 (UI).
- **RingCentral in Nexus Mail (Nov 5 2026, kept under contract).** `lib/ringcentral.ts`: app-level env `RINGCENTRAL_CLIENT_ID` / `RINGCENTRAL_CLIENT_SECRET` (REST API app, JWT auth flow; optional `RINGCENTRAL_SERVER`), each person pastes their own JWT in Mail → Settings (`/api/nexus/messages/ringcentral`) → stored encrypted (`encryptJson`, needs `CREDENTIALS_ENC_KEY`) in `message_channels` (channel_type `phone`, `config.provider='ringcentral'`, `config.jwt_enc`, `numbers`, `sms_from`). Sync rides the minute cron + browser sync: `message-sync` (SMS + voicemail + read/unread changes; Fax skipped) and `call-log-sync`, continuing from `config.rc_msg_sync` / `rc_call_sync` (FSync 30 days on first run / bad token). One conversation per other number: `external_thread_id = 'rc:+1…'`, messages `rc:msg:<id>` / `rc:call:<id>`; texts `source_type 'sms'`, calls + voicemail `'phone'` (**migration 223** adds the enum value — calls are skipped until it runs). Voicemail audio / MMS stream through `/api/nexus/messages/attachment` (`rc_uri`). Text back: `/api/nexus/messages/send` with `kind:'text'` → `rcSendText` from `sms_from`. Read here → `PUT message-store/{id} readStatus` (`lib/mail-actions.ts`). Folder `phone` = Texts & calls. UI `components/nexus/mail/MailText.tsx` (bubbles, call lines, voicemail player, text box, New text). RC app scopes needed: Read Accounts, Read Messages, Edit Messages, SMS, Read Call Log. Tests: mail/t2.ts 22. Separate from job texts (Twilio, below).
- **Mail extras (Nov 5):** reconcile every 10 min (Gmail id lists for in:inbox / is:unread / is:starred / in:trash → fixes any stored message that disagrees; Settings shows Gmail's own inbox-unread count); folders `all_inbox` (Inbox, default) / `inbox` (Priority) / … in `lib/mail-folders.ts`; select many + Mark all as read = `POST /api/nexus/messages/threads/bulk` (`ids` or `folder+all`); actions shared in `lib/mail-actions.ts`; Star is shown as **Flag**; signature can hold a picture (`lib/mail-signature.ts`: data: images → inline `cid:` parts, multipart/related).
- **Google Calendar sync (rewritten Dec 8 2026) — `lib/gcal-sync.ts`.** Each person's Google Calendar gets only THEIR things: tasks with a due date (owner = `assigned_to`, else `created_by`; any status but done), jobs with a scheduled date (owner = `assigned_to` profile → Clerk id, else `assignee_id` technician's `clerk_user_id`; any status but finished; time sent as Eastern wall time), deal / lead steps with a date (`crm_activities` meeting/call/visit/demo/site_walk/task, not done; owner = `created_by` Clerk id or profile id; a lead "Follow-up scheduled" step is skipped because its task carries it), and Nexus `calendar_events` (not `source` google / schedule — the website scheduler already puts those on Google). Pushed RIGHT AWAY from the routes (`syncTodoNow`, `syncWorkOrderNow`, `syncActivityNow`, `syncEventNow`, `removeMappedNow`, `removeEventNow` — never throw) and again by Inngest `nexus-sync-calendars` every 15 min (`syncUserCalendar`, also removes anything done / deleted / reassigned). Mapping in `gcal_events` (`source_type` todo|work_order|activity); the calendar screen hides mapped rows (`source_type is null`) so items don't show twice. A Google event deleted by hand is made again; Google's refusal is kept and "Sync now" says what failed (expired sign-in → "reconnect Google Calendar"). Never call the full sync from the browser after creating an event (it can double it). Tests: scratch gtest/t.js 20 (fake DB + fake Google).
- **Morning open-ticket reminders (Dec 4 2026).** `lib/ticket-reminders.ts` + Inngest `nexus-ticket-reminders` (daily 7:00 ET, event `tickets/reminders.send` = run now). One email per person listing their open tickets ≥ 24 h old, oldest first (red ≥ 7 days, orange ≥ 3): work orders not finished (`DONE`) and NOT on hold / waiting on parts (`PAUSED` — "stuck" jobs are skipped on purpose) → `assigned_to` profile email, else `assignee_id` technician email; no one assigned / no email → info@gateguard.co, which also gets every open service request (`wo_requests` new / acknowledged). Resend batch with a per-day idempotency key (a retry never double-sends). No migration.
- **Job texts (two-way SMS) = Twilio.** `lib/wo-texts.ts` (send + save on thread, match replies, verify `X-Twilio-Signature`), table `wo_texts` (212). Incoming: `/api/webhooks/twilio/sms` (middleware bypass, signature required; set the Twilio number's "A message comes in" webhook to it; `TWILIO_SMS_WEBHOOK_URL` overrides the URL used for the signature if behind a proxy). A reply is matched to the job we last texted that number about (45 days), else the newest open job at a site whose contact/PM has that number, else saved as unmatched (corporate places it). Job thread: `/api/maintenance/[id]/texts`. Customer-update texts + On my way/Arrived/Done also log to the thread. Written update presets: `lib/wo-updates.ts` (`autoOn` marks which job event each would auto-send on later).
- **Inactive / take offline (corporate only).** Engine `lib/decommission.ts`, API `/api/sites/[id]/decommission` (GET + actions deactivate/reactivate/removal_job/device/close_out), `/api/customers/[id]/status`, tech side `/api/maintenance/[id]/removal` (Removal jobs only, guardWorkOrder). `sites.status`: active · inactive · decommissioning · decommissioned. Billing stops because `generate-monthly` only bills `status = 'active'` — keep it that way. Inactive pauses `gate_watches.enabled` + `client_portals.status → disabled` and remembers the ids in `sites.decommission` so Reactivate turns back on only those. Removed devices = `site_assets.status 'removed'` + `removed_to` (stock/disposed/left_on_site). UI: status button in `SiteCommand` header → `systems/Decommission.tsx`; Systems + Locations hide inactive (Show inactive toggle; search still finds them); site pickers skip them; `RemovalCard` in the job drawer; `CustomerStatusBox` in `CustomerSiteFinder`. Vendor logins are NOT auto-deleted — corporate removes them in Setup & keys.
- **Finance (Admin → Finance) = corporate `role: admin` + a per-person 6-digit code.** Code engine `lib/finance-auth.ts` (`requireFinance(req)` first in EVERY `/api/finance/*` route — corporate + admin + active `finance_access` row + live `gg_fin` cookie; slides the idle window by re-setting the cookie, so routes must call `setSessionCookie(res, gate.token, gate.idle)`). 5 wrong tries → 30-min lockout; lock / code reset rotate `session_nonce` so old cookies die. Session HMAC key is derived from `CREDENTIALS_ENC_KEY`. Owners = env `FINANCE_OWNER_EMAILS` (comma list, default rfeldman@gateguard.co): only they set/reset/remove codes (`/api/finance/codes`); an owner with no code may set their own first one. Outlook engine `lib/finance-outlook.ts` (`buildOutlook`): starting cash = QuickBooks bank (`overview()`), open QB bills (due date, past due → today) + open QB invoices (due date; 1–60 d late → next week as estimate; >60 d late left out) cached 30 min in `qbo_report_cache` (`finance:bills|invoices:<date>`), monthly site billing (same formula/filter as `generate-monthly`, from next month, +`collect_lag_days`), payroll from `finance_settings`, recurring items from `finance_recurring` (221; an out item is skipped in a month where an open QB bill from the same payee is due), Gate Guard's own open POs (sent/confirmed/partial, expected + 30 d). Resident-funded fees not modelled yet. **Bank activity** = `lib/finance-bank.ts`: last 90 days of QuickBooks-RECORDED transactions in `AccountType = 'Bank'` accounts (Purchase / Deposit / Transfer / SalesReceipt / BillPayment / Payment — not the raw bank feed "For review" list, which Intuit's API doesn't expose); card-account purchases skipped (cash leaves when the card is paid); bank→bank transfers skipped; BillPayment, Payment, and Deposits made only of invoice payments are `counted` and can't be made recurring (already in the outlook — double count). `suggestRecurring` = same normalized payee, 2+ monthly (3+ weekly/biweekly), steady gap + amounts within 15%. API `/api/finance/transactions` (GET + actions make_recurring / not_recurring / clear / add_rule / update_rule / stop_rule; make_recurring re-reads the txn server-side and links all past txns from that payee). **UI = one page in the Admin light look** (`components/nexus/systems/shared` `.sy` + `Card` + `Sheet`): `InternalSurface` returns `FinancePage` in place of Admin; headline KPIs, cash chart, direct-method cash flow statement (beginning cash → receipts → disbursements → ending cash, accounting brackets), Bills due, Recurring, Bank activity; all editing in pop-ups (period detail, bills + vendor tiers, recurring, bank transactions, settings, codes). Tests: scratch fin-test.ts (37) + fin-auth-test.ts (21) + fin-bank-test.ts (31) with fake Supabase/QuickBooks.
- **QuickBooks throttling (Nov 5 2026):** Intuit allows ~10 requests in flight per company (+500/min) and answers `429 ThrottleExceeded` (errorCode 003001). `qboApi` in `lib/qbo.ts` now keeps at most 4 in flight per server instance (`QBO_MAX_INFLIGHT`) and waits + retries 429 up to 4 times (Retry-After, else 1/2/4/8 s); `qboJson` only retries 5xx itself. Finance loads the outlook THEN bank activity (not together). **The real bank balance is NOT in the API** — `Account.CurrentBalance` is the QuickBooks book balance; the bank-feed balance and "For review" list aren't exposed (Intuit's bank-feed program only pushes INTO QuickBooks). Finance labels it "Cash in QuickBooks".
- **Admin Sales report (Nov 5 2026):** `/api/nexus/admin/rollup` also returns `leads.newThisMonth/newLastMonth` (all leads created, incl. converted — head counts), `leads.recent` (8 newest open), `opps.wonLastMonth(+Value)`, `opps.openList` (8 biggest open; newest if no financial access) and `opps.wins` (8 latest). Amounts are 0 without `canViewFinancials`. `AdminReportConsole` `SalesReport` card; a deal opens via `/?deal=<id>` → `SalesSurface` opens its OpportunityGlassWindow; a lead opens the leads list (`?hub=leads`).
- **Package rooms (Nov 11 2026, Part 14 · Nexus Parcel).** Rules + logic `lib/packages.ts` (fees, sections, room view, actions) — keep rules there. Nexus: Systems → property → **Packages** tab (`components/nexus/systems/PackagesTab.tsx`, API `/api/sites/[id]/packages`; view/operate = `canOperate 'doors'`, setup = corporate or dealer admin; fee "confirmed" flag corporate only). Property portal: `/portal/<slug>/packages` (`components/portal/ops/PackagesClient.tsx`, API `/api/portal/[slug]/packages`; view = portal PIN, every change = personal manager PIN; managers never see device ids/checklist). **Pickup is ALWAYS allowed** — fees post to the resident's account at pickup (`fee_cents`), never block. Fee = (days − free days) × daily, capped; room-down time (`fee_paused_ms`) excluded; defaults 5 free / $3 / $30 cap are UNCONFIRMED (`settings.fees.confirmed`). Day sections rotate (5 under 120 units, 8 above) + fixed Floor/Fridge/Staff hold/Yellow. Service mode = `service_until` (auto-ends; the Jetson reads it). Go live needs the 9-step checklist (corporate can override). Bench test data = `source 'test'` (Room setup → Add/Remove test packages). **Edge box check-in (Dec 16 2026, migration 253):** the room's Jetson (`apps/edge-agent` in the monorepo, service `gg-room`) posts its outbox to `POST /api/edge/package-room/events` (middleware bypass — no Clerk; credential = HMAC-SHA256(room device key, `ts.body`) in `X-GG-Sig`, `X-GG-Ts` ±5 min, `X-GG-Device` = `edge_device_id`). `lib/package-edge.ts` maps box events (session / package / issue / section_assigned / service / door_scan_refused) into the 225 tables as idempotent upserts on the box's UUIDs; a bad event is skipped + reported, never blocks the queue; updates `package_rooms.health/last_seen_at/last_seq`. Nexus → box commands go in `package_room_commands` (unlock / service / service_off / sections; expire after 2 min unless set longer) and ride back on the reply — the box takes no inbound calls. Service mode in `runPackageAction` queues a `service`/`service_off` command. Device key: Room setup → **Make key** (`device_key` action, setup users) — shown once, stored encrypted (`device_key_enc`, `lib/crypto-creds`), never sent to a browser (`loadRoomView` strips it, adds `device_key_set` + `box_online` = checked in < 90 s). Session kind `unknown` = door opened with no scan/app/service. Tests: scratch edgetest/t.ts 21 (incl. Python-signed batch from the real box code). Not built yet: label photo → resident, resident notice + one-time pickup link, `/api/mobile/packages`, driver screens. Pure-function checks: fees/carrier/sections 22.
- **Stock + who pays (Nov 19 2026, Catalog phase 1, migration 236).** Plan = NEXUS `claude/Catalog-Rework-Plan.md`. Rules in `lib/stock.ts` — keep them there. Places = `stock_locations` (warehouse / truck (one per tech, auto-made the first time the tech adds a part) / site spare shelf; `org_id` NULL = Gate Guard's own → corporate only); on hand = `stock_moves` in − out (view `stock_levels`, never edit counts in place — a count adds a correcting move); low stock = `stock_minimums`. Job parts (`/api/maintenance/[id]/parts`): a catalog part comes out of `from_location_id` (default the assigned tech's truck); going below zero is allowed + returns a "count it" warning; removing a part reverses its moves. **Who pays** (`work_order_parts.bill_to`): plan property (same test as `generate-monthly`) → `plan` ALWAYS by default, else `property` (billable); warranty action → `warranty`; the job's own who-pays sets the default. Gate Guard can switch any line, a dealer only on their own jobs (job guard), the field app (tech code) never to billable. Only `property` lines are billable; every line counts as spend. **Cost frozen at use:** Gate Guard jobs at `product_costs.gg_cost`, dealer jobs at `products.dealer_cost` (dealer pricing tiers Silver/Gold/Platinum/Diamond replace this in phase 3). POs: line `site_id` = bought for that property's plan; PATCH status → received puts outstanding lines into stock (tagged lines → that property's shelf). **Spending vs plan** (`lib/plan-spending.ts`, `/api/sites/[id]/spending`) = Gate Guard ONLY (403 for dealers): plan income vs parts covered + labor on plan jobs at $65/h. UI: Catalog → **Stock** (`components/nexus/catalog/StockPanel.tsx`), Finish job part picker + who-pays chip, Systems → Service ("Spare parts on site" everyone, "Spending vs plan" corporate). `inventory_items` is read-only legacy: copied once by 236 (only lines tied to a product / SKU match; the rest are listed in Stock to link by hand); before 236 runs the parts route keeps the old decrement. Tests: ct/t6.ts 47 (API), ui/t236.py 43 (UI).
- **Installed units (Nov 19 2026, Catalog phase 2, migration 237).** Rules in `lib/assets.ts`. ONE record per physical unit = `site_assets` (gate/door `opening_id`, `parent_asset_id` = part of a bigger unit, `replaced_by_asset_id`, `qr_code` 10 chars no look-alikes, `installed_part_id`, `warranty_expires_at` = install + product `warranty_months`). A catalog part marked **Replaced** (`work_order_parts.action 'installed'`) on a job at a property makes the new unit there (`serial_number`, `replaces_asset_id` in the parts POST → old unit `status 'replaced'`, children move to the new one); removing the part undoes it (`undoInstall`). Confirming a job equipment item (`wo_installed_equipment`, PATCH now whitelisted) makes/links its unit (`site_asset_id`); 237 copied confirmed rows once (same serial or job+name = link, not copy). Systems → property → **Equipment** tab (`components/nexus/systems/EquipmentTab.tsx`): units by gate/door, unit page (details, part of / has, replaced chain, history, QR), add, mark removed, **Print QR labels** (Avery 5160 or 2"×1" roll; print window). QR codes are drawn by `lib/qr.ts` (no package; decoded by OpenCV in tests). Label → **`/a/<code>`** (public, middleware bypass): "Report a problem with Front Gate — …" → `/api/request` with `unit` → `wo_requests.asset_id` + area. Deep link `/?tab=systems&site=<id>&asset=<id>`. Jobs open in the new job view `/?tab=jobs&job=<id>` — never the old dark `/maintenance/[id]` page. Tests: ct/t7.ts 29 (API), ui/t237.py 43 (UI + QR scan).
- **Leads (Nov 23 2026, migration 238).** A lead opens as a **full page** `components/nexus/leads/LeadPage.tsx` (same look as DealPage — reuses its exported `PAGE_CSS`), from the panel's ⤢ / "Open full page", search, or **`/?tab=opps&lead=<id>`** (SalesSurface → LeadsHub `openLeadId`). The old `/crm/leads/[id]` page now just redirects there — never link to it. **Status** = Open · Contacting · Stuck · Lost (`LeadStatus.tsx` `LeadStatusBar`; Stuck/Lost ask why) → lead-window POST `set_status` {status, reason}: open = stage new (clears contact stamps), contacting = stage contacted (keeps proposal/"info sent"), stuck = `stuck_at`/`stuck_reason` (stays on lists, red tag, Stuck view), lost = stage lost + `lost_at` (off the lists; search opens its page to bring it back). A board/stage move clears Stuck. `/api/nexus/leads` rows carry `status`, `stuck_reason`, `stuck_since`; `?id=<lead>` returns one lead in any status. Tests: ct/t9.ts 16 (API), ui/ld.py 25 (UI).
- **Outside vendors (Nov 23 2026, migration 239).** Rules in `lib/vendor-jobs.ts`. Vendor list = existing `subcontractors` (org_id NULL / corporate = Gate Guard's own; dealers see only theirs). Send a job from the job view's **Vendor card** (`components/nexus/ops/VendorCard.tsx`, API `/api/maintenance/[id]/vendor`, signed-in staff + guardWorkOrder, never the tech code) → one row in `work_order_subcontractors` + a private link **`/v/<secret>`** by text (Twilio) / email (Resend) or copied; only sha256(secret) is stored; resend = new secret (old dies); remove = dead at once; 60-day expiry. Public page `components/vendor/VendorJobPage.tsx` + API `/api/v/[token]` (middleware bypass): shows ONLY property, address/maps, gate/door, problem, access notes, gate code, on-site contact — never prices/billing/other jobs. Vendor: Accept / Decline (why) → On my way → Arrived → Done (note + sign-off; does NOT complete our job) · notes → `wo_comments` · photos → `work_order_photos` (`uploaded_by 'Vendor · <name>'`, files must be under `work-order-photos/<wo>/vendor-<link8>-`). **We set the date** — vendor can only request another day → staff Move job / Keep the date. Invoice (amount, #, note, PDF/photo) → staff Approve → `job_costs` row (cost_type subcontractor, source auto, source_id = link) + on Gate Guard vendors a QuickBooks bill via `pushVendorBill` (next sync when auto-sync is on, or Sync now; expense account = `qbo_settings.vendor_account_id`, QuickBooks page → Outside vendors; bill tagged to the property's customer); bill paid in QB → `invoice_status 'paid'`. Send back (why) → they fix + resend. Staff who sent it get an email on decline / date request / done / invoice. Old access-code portal `/api/subcontractors/portal` retired (410 — it exposed whole job rows). Tests: ct/t10.ts 46 (API), ui/vd.py 20 (UI).
- **Public link pages never show Nexus chrome (Nov 23 2026):** `PortalShell` `isPublicLink` = `/a/` (unit QR), `/v/` (vendor job), `/request/` (property service request) → standalone, no AdminLauncher. `/request/[siteId]` loads the property on the SERVER (`page.tsx` → `RequestForm.tsx`); the old in-browser lookup hit the sign-in-only `/api/sites/[id]`, so signed-out visitors always got "Property Not Found". Inactive / decommissioned properties show not found.
- **PO lines for a property (Nov 23 2026):** Operations → Procurement: each new-PO line and each line on an open PO has a "For stock / For <property>" picker → `purchase_order_items.site_id` (POST items or PATCH `/api/purchase-orders/[id]` `{ tag_line: { item_id, site_id|null } }`, guardSite, refused once received/closed/cancelled). Receiving puts tagged lines on that property's spare shelf and they count in its Spending vs plan. A failed line insert now returns 500 and deletes the empty PO (was swallowed).
- **Leads Won / Lost (Nov 23 2026):** a lead made an opportunity is **Won** automatically (`opportunity_id` or stage converted/won) — off the working lists, on Leads → **Won**; Lost (`lost_at` or stage lost/dead/closed) → Leads → **Lost** with the reason. `GET /api/nexus/leads?closed=won|lost` (newest 500). `/api/crm/opportunities` POST with `lead_id` also closes the lead (awaited). Opportunity name is editable (Deal section, `name` can't be blank). Deal health / board "next step" = open dated activities **+ open tasks linked to the deal** (`nextSteps()` in `lib/sales-deals.ts`).
- **Email sequences in Leads (Nov 23 2026, migration 240).** Rules in `lib/lead-sequences.ts`. Tables `lead_sequences` (org_id NULL = Gate Guard), `lead_sequence_steps` (day_offset, subject, body with `{first_name} {contact_name} {property} {company} {units} {city} {rep_name} {rep_first}`, same_thread), `lead_sequence_runs` (one live run per lead — partial unique), `lead_sequence_sends` (unique run+step = never sent twice; counts the cap), `leads.do_not_email`. Sends from the REP's own Gmail (`message_channels`, never another address); email 1 goes when they press Start (edits kept in `step1_subject/body` if it has to wait); Inngest `nexus-lead-sequences` every 2 min weekdays 8:00–16:58 ET sends the rest, ONE per rep per run, max 50/rep/day. Stops on: reply from the lead's address (a reply starting "stop" → Do not email), bounce (mailer-daemon in the thread), Lost / Won / deleted / Do not email; marking Stuck stops it (lead-window) but a Stuck lead CAN start one. Gmail reconnect error → paused ("Resume" after reconnecting); 3 failures → paused. Every send + start/stop on the lead timeline (`crm_activities`). UI: `SequenceCard` (lead panel + lead page), `SequencesAdmin` (Leads → Sequences, admins: Gate Guard admins = Gate Guard's own, dealer admins = their company's), Leads "In a sequence" view + tag. APIs `/api/nexus/sequences`, `/api/nexus/leads/[id]/sequence`. Two starter sequences seeded by 240. Tests: ct/t14.ts 59 (API, fake Gmail), ui/sq.py 33.
- **Task tags (Nov 23 2026):** each tag name gets its own soft color, same for the same name (`tagColor()` in `components/nexus/tasks/shared.tsx`, 10-color palette) — board, task panel, tag picker.
- **Stripe webhook** (`/api/billing/webhook`) also marks invoice payment links paid (`invoices.stripe_payment_link_id`, or `metadata.invoice_id` / `work_order_id`); ACH waits for `checkout.session.async_payment_succeeded`. Add that event in the Stripe dashboard.
- **PostgREST 12.2: `.or()` on an UPDATE/PATCH fails** with a bogus "column … does not exist". For conditional updates (locks, claims) use an RPC (see `claim_campaign_step`, migration 208).
- **Shelly relays are matched by DEVICE NAME, not room.** `listSiteShellyRelays` only returns devices whose name contains the site name (or the `device_tag` field). If a relay is named "Front Gate" it won't match site "East Ponce Village" — set `device_tag` or rename the device. Server field = the account's API shard host (`shelly-12-eu.shelly.cloud`), not `control.shelly.cloud`.

---

## SESSION PROCESS RULES (enforce every task)

1. Before touching any code, list every file to be edited — if >3 files, confirm first
2. Never touch `PortalShell.tsx`, `Sidebar.tsx`, `layout.tsx`, `globals.css` unless explicitly named
3. One task = one commit
4. If git lock appears: stop, give exact `rm -f .git/index.lock .git/HEAD.lock` commands — no workarounds
5. Never "clean up," refactor, or rename anything not in scope
6. Never change light/dark mode, spacing, or fonts unless that is the specific request

---

## THE FOUR APPS — Never Confuse These

| App | Repo | URL | Purpose |
|-----|------|-----|---------|
| **Dealer Portal** | `gateguard-portal` | portal.gateguard.co | Dealer ops: quoting, field service, KB, billing, reps. **THIS REPO.** |
| **GateCard** | `gatecard.co` | gatecard.co | Property platform: visitor mgmt, resident kiosk, Brivo↔UniFi middleware |
| **SOC** | `gateguard-dispatch-ui` | ggsoc.com | Call center / SOC agent interface. Live. DO NOT BREAK. |
| **Visitor Kiosk** | (separate) | stonegate-visitor.vercel.app | Fully deprecated. Do not touch. |

**Hard rule:** Visitor mgmt/resident sync → gatecard.co. Dealer ops/quoting/field service → portal.

---

## DEPLOYMENT ENVIRONMENTS

| Environment | URL | Branch | Supabase | Rule |
|-------------|-----|--------|----------|------|
| **Beta** | `gateguard-portal-git-beta-gate-guard.vercel.app` (Vercel preview URL — NOT beta.portal.gateguard.co) | `beta` | Beta project | New features go here first |
| **Live** | portal.gateguard.co | `main` | Prod project | Only after Russel approves from beta |

**Always run migrations on beta Supabase first, then prod.**

> **⚠️ Clerk satellite gotcha (Aug 2026):** beta is reached via the Vercel *preview* URL above, not a custom domain. The Clerk satellite env vars (`NEXT_PUBLIC_CLERK_IS_SATELLITE` / `_DOMAIN` / `_SIGN_IN_URL`) point at `beta.portal.gateguard.co`. Satellite mode now only activates when the **request host matches** that domain (`middleware.ts` + `app/layout.tsx`), so the preview URL falls back to plain Clerk and the login renders. If sign-in ever goes blank on beta again, verify that host-gating is intact — don't blindly force `isSatellite` from the env var alone.

---

## TECH STACK

- Next.js 14.2 App Router, TypeScript
- Supabase (pgvector for embeddings, RLS everywhere)
- Clerk auth — roles: `admin`, `supervisor`, `agent`, `dealer`
- `/tech` routes: `x-tech-code` header = `TECH_ACCESS_CODE` env var (no Clerk)
- Client approval pages (`/quotes/[id]/approve`, `/quotes/[id]/proposal`): no auth, public
- Claude Haiku `claude-haiku-4-5-20251001` — all KB/diagnostic/survey calls
- OpenAI `text-embedding-3-small` (1536 dims) — PDF chunk embeddings
- Mapbox GL JS v3.3.0 — `/map`, site detail pins, dispatch split-view
- Resend — transactional email. Env: `RESEND_API_KEY`
- Stripe — invoice payment links. Env: `STRIPE_SECRET_KEY`, `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY`

---

## DESIGN SYSTEM

> **★ NORTH STAR — Apple-grade. Every interface (Portal, Property, Resident) should look and feel like an Apple interface (macOS/iOS): Fortune-500 polished, never cartoony.** Neutral graphite canvas + ONE accent (system blue `#0A84FF`); semibold (600) type, not black 800; tight corners (card 12 / control 10 / pill 6); 1px hairline separators; flat surfaces, NO neon glow; semantic colors (red `#FF453A` / green `#30D158` / orange `#FF9F0A`) only as small status dots, used sparingly. Full standard + tokens → **`docs/DESIGN_LANGUAGE.md`**; canonical mock → `outputs/gg-myday-apple.html`. The brand-blue/steel notes below are legacy; new work follows the Apple-grade standard.

- **Admin (people tab, `InternalSurface`) is ALL light (Nov 5 2026):** tool windows = `InternalDetailShell` → the `.sy-sheet` light window (same as Property portals), bodies on `#F5F5F7` with white rows; palette = `components/nexus/systems/shared` tokens (TEXT `#1D1D1F`, MUTED `#6E6E73`, BLUE `#0071E3`, GREEN `#1A7F37`, ORANGE `#B25000`, RED `#D70015`). Converted: Our costs, ARIA save caps, Tracker, Dealer onboarding, Users & features, Site logins, Sites to set up (+ `/admin/costs`, `/admin/aria-caps`). Still dark (shared app-wide, convert separately): `UserGlassWindow`, `AddPersonWizard`, `SiteDetailDrawer` (OperationsHub).
- **Portal:** light theme, `#F8FAFC` bg, `#6B7EFF` brand blue, dark sidebar `#0C111D`
- **Sidebar gradient (May 2026):** `radial-gradient(ellipse at 50% 68%, #0d2150 0%, #060e28 38%, #020810 68%, #000306 100%)` — applied as inline style on `<aside>` in Sidebar.tsx; replaces flat `bg-[hsl(var(--sidebar-bg))]`
- **Tech tool:** two-tone — `#0B1728` dark navy topBar + `#FFFFFF` cards on `#EEF2FF` bg
- **Fonts:** Inter (portal) + IBM Plex Mono (tech tool headers, chips)
- **Step colors:** blue=VERIFY, amber=ACTION, green=RESOLVED, red=ESCALATE, purple=MEASURE
- **Never:** use `\n` in docx-js, unicode bullets, `WidthType.PERCENTAGE` in tables

---

## KEY SOURCE FILES

### Dashboard
| File | Purpose |
|------|---------|
| `app/page.tsx` | Tactical Hub Dashboard — 4 KPI cards, EOS + Team section, All Accounts table, System & Alerts ops panel |

**Dashboard design notes (`app/page.tsx`):**
- Server component — Supabase fetches: active account count, quote pipeline, open work orders, account rows (12 most recent)
- **4 grouped KPI cards:** Revenue & Pipeline, Ops Health, Account Growth, Critical Alerts — `grid-cols-2 lg:grid-cols-4`
  - Mobile: compact (icon + label header + one primary metric + 1-line sub). Secondary metrics hidden with `hidden lg:flex`
  - Desktop: full rich layout with dividers, secondary metrics, demo/live badges
- **EOS + Team Performance (3-col → single col mobile):** Q2 Rocks with per-rock status badges | Team XP (progress bar, streak, leaderboard) | Active Challenges + Scorecard Pulse — `grid-cols-1 lg:grid-cols-3`
- **Bottom row (2/3 + 1/3 → stacked mobile):** All Accounts table (`lg:col-span-2`) + System & Alerts ops panel — `grid-cols-1 lg:grid-cols-3`
  - Table hides "Added" date + row actions on mobile: `hidden lg:table-cell`
  - Row hover: "+ Add to L10" button + Eye + Settings
- **System & Alerts panel:** Alerts feed + Quick Actions grid (New Quote / Work Order / Add Account / View SOC) + Platform Status — all in one right column
- **Header:** TopBar with "+ Post Update" button inline next to AISearch
- Static data: `q2Rocks`, `scorecardPulse`, `teamLeaderboard`, `activeChallenges`, `notifications`
- Derived: `rocksOnTrack`, `myXP`, `xpNext`, `xpPct`
- lucide require(): `ShieldCheck, Target, Trophy`

### Quotes
| File | Purpose |
|------|---------|
| `app/quotes/page.tsx` | List page — KPI sparklines, bar funnel pipeline, 2-col layout (table + Deal Velocity), filter tabs with counts |
| `app/quotes/new/page.tsx` | Mode picker: Line Item Builder + Survey Wizard |
| `app/quotes/[id]/page.tsx` | Full editor: sections, optional items, pricing sidebar, proposal v2 panels |
| `app/quotes/[id]/proposal/page.tsx` | Customer-facing proposal (no auth, no sidebar) |
| `app/quotes/[id]/approve/page.tsx` | Client approval page (no auth, no sidebar) |
| `app/api/quotes/route.ts` | GET (list) + POST (create) |
| `app/api/quotes/[id]/route.ts` | GET/PATCH/DELETE — includes migration 091 fields |
| `app/api/quotes/[id]/items/route.ts` | GET + POST line items |
| `app/api/quotes/[id]/items/[itemId]/route.ts` | PATCH + DELETE single item |
| `app/api/quotes/[id]/public/route.ts` | No-auth: approve/decline/sign |

**Quotes list design notes:**
- KPI sparklines: Active MRR (bar/green), Pipeline MRR (line/brand blue), Dealer Override (dashed/purple with green target line) — delta trend badges below each
- Pipeline funnel: horizontal bar per stage (Draft→Sent→Viewed→Accepted), clickable to filter table, proportional width to stage MRR
- 2-col bottom: `grid-cols-[1fr_280px]` — quotes table left, DealVelocityPanel right
- DealVelocityPanel: conversion funnel bars, avg time to Sent/View/Accept metric cards, win rate progress bar
- Filter tabs: underline style with live count badges, not button-group style

**Quotes new page design notes (`/quotes/new`):**
- `SCENARIO_TEMPLATES` array (module scope) defines 6 CPQ starting scenarios with pre-built `items[]`
- `CPQ_DEPS` map (module scope) defines SKU → required item descriptions for dependency checks
- `loadTemplate(scenario)` pre-populates `liItems`, sets `liStep(1)`, switches to `line_item` mode
- AI Voice Import card routes to `survey_import` mode instead of builder
- 3-col grid on lg screens; bottom row has Survey Wizard + Import Survey fallbacks
- `Package, ShieldCheck, Mic2` added to the require() import block

**Quote builder design notes (`/quotes/[id]`):**
- `CPQ_DEPS` (module scope) maps item SKU → required descriptions; builder shows amber warning if missing
- `MARGIN_APPROVAL_THRESHOLD = 25` — below this %, Send locks → "Request VP Approval"
- Estimated blended margin: hardware `subtotal * 0.53` cost assumption (47% margin), MRR `mrrTotal * 0.25` (75% margin) — replace with real `unit_cost` once migration 092 runs
- `viewMode` state (`'internal' | 'presentation'`) — toggle in top bar; Proposal View opens `/quotes/[id]/proposal` in new tab
- Internal Financial Summary sidebar card: SVG donut ring (green ≥40%, amber ≥25%, red <25%), revenue/cost rows, approval badge
- Auto-Approved badge (emerald) or Approval Required badge (amber) in top bar breadcrumb row

### Dispatch
| File | Purpose |
|------|---------|
| `app/dispatch/page.tsx` | Dispatcher page — TopBar, KPI cards, Work Orders (list/board toggle), Tech Roster (leaderboard + per-tech codes), Schedule timeline; mobile 3-tab layout |
| `app/api/dispatch/technicians/route.ts` | GET (list, includes tech_code) + POST (add tech) |
| `app/api/dispatch/technicians/[id]/route.ts` | PATCH (update any field incl. tech_code) + DELETE |
| `lib/tech-auth.ts` | Shared `isTechAuthed(req)` — global env var OR per-tech DB code lookup |

**Dispatch design notes:**
- `boardLayout` state (`'list' | 'board'`) persisted to `localStorage` key `gg_dispatch_layout`
- `mobileTab` state (`'jobs' | 'schedule' | 'roster'`) controls mobile tab visibility
- Leaderboard: top 3 techs sorted by `techStreak(techId)` hash function (deterministic, 0–12 range)
- Per-tech codes: `GG-{INITIALS}-{4digits}` format; Generate/Regen calls `PATCH /api/dispatch/technicians/[id]` with `{ tech_code: code }`; Copy uses `navigator.clipboard.writeText()`
- `isTechAuthed()` checks global `TECH_ACCESS_CODE` env var first (fast, no DB), then queries `technicians.tech_code` — no changes needed in `/tech/page.tsx`
- Migration 093 must run before Generate Code flow works

### ARIA — Lead Intelligence
| File | Purpose |
|------|---------|
| `app/aria/page.tsx` | Full redesign: split list+detail layout, TopBar, `#F8FAFC` bg, 4 tabs (Property / Decision Maker / Intel / SCOUT), Intel DB panel, mobile 4-tab + bottom nav |
| `app/api/aria/research/deep/route.ts` | Single unified search: 12-15 Tavily + EDGAR + PUC + city permits + ISP press + Apollo + Proxycurl + PDL; Executive Truth Loop; Claude Sonnet synthesis; behavioral profile + pitch strategy + freshness score; auto-upserts to `aria_properties` after synthesis |
| `app/api/aria/searches/route.ts` | GET saved searches (scoped to org) + DELETE |
| `app/api/aria/searches/[id]/import/route.ts` | POST: stamp `assigned_to_user_id` + `assigned_to_name` + 7-day `temp_hold_expires_at` on import |
| `app/api/aria/scout/launch/route.ts` | POST: launch SCOUT outreach for imported lead IDs |
| `app/api/aria/usage/route.ts` | GET: my/org/hierarchy search counts |
| `app/api/aria/properties/route.ts` | GET (paginated + filterable intel DB) + POST (batch upsert from deep route) |
| `app/api/aria/properties/[id]/route.ts` | GET single + PATCH sales cycle fields (stage, notes, rep, contact date) |
| `app/api/aria/test/route.ts` | Diagnostic: raw API calls per step, no Haiku processing — use to audit ground truth before engine changes |
| `supabase/migrations/094_aria_ownership.sql` | `show_leads.assigned_to_user_id`, `assigned_to_name`, `temp_hold_expires_at` |
| `supabase/migrations/098_aria_intelligence_db.sql` | `aria_properties` (persistent, never deleted) + `aria_tech_providers` (auto-growing catalog) + RPCs |

**ARIA page design notes (session 6 — single-search architecture):**
- **No more Base/Deep split** — one search type, always calls `/api/aria/research/deep` with `{ query }`
- Left panel (260px): search input + Launch ARIA button + prospect list + Re-run (↺) button on saved searches + example queries + saved searches when idle
- Right panel: `activeTab` state (`'property' | 'dm' | 'intel' | 'scout'`) — 4 tabs in detail header
- **Intel DB button** in TopBar (Globe icon + count badge) — toggles `IntelDBPanel` in right panel
- `IntelDBPanel`: search/filter bar (All / Critical / Expiring / SARA), property list with score + stage + expiry badges, detail panel with full proptech + connectivity + sales notes editor + stage selector + Re-research button
- Pipeline animation: 5-phase pipeline shown in right panel during `isRunning`; phases animate with `PHASE_DURATIONS` + `aria-fill` / `aria-shimmer` keyframes
- Mobile: `mobileTab` state (`'list' | 'property' | 'dm' | 'scout'`), bottom nav 4 tabs fixed at 56px
- `require()` needed for `LayoutList, ArrowLeft`

**ARIA deep engine (session 14 — v7.6):**
- Current version: `v7.6`
- Model: `claude-sonnet-4-6`
- APIs (graceful fallback if keys absent): Apollo (`APOLLO_API_KEY`), Prospeo (`PROSPEO_API_KEY`), NinjaPear (`NINJAPEAR_API_KEY`, formerly ProxyCurl), PDL (`PDL_API_KEY`)
- Apollo endpoint: `POST /api/v1/people/match` (name + domain → email + phone). Old `/mixed_people/search` is deprecated (was returning 403). Auth: `Bearer` token.
- Executive Truth Loop: LinkedIn searches find names → Apollo `/people/match` enriches top contact → NinjaPear Employee API validates still employed → all three run in one `Promise.all` (no sequential wait)
- FCC Broadband Map: now `POST /api/public/map/listAvailability` with JSON body (was GET → 405)
- NinjaPear Employee API: `GET /api/v1/employee/profile?first_name=X&last_name=Y&employer_website=Z` — no LinkedIn scraping; `work_experience[].end_date === null` = currently employed
- Timeout caps: Tavily 6s, Serper 5s, Apollo 4s, NinjaPear 4s — prevents 504
- Steps 3+4+5+6 run concurrently; within Step 6: emailFormat + Apollo + NinjaPear all parallel
- New searches: temporal resident reviews (date-filtered, site-targeted), vendor footprint (uses live `mdu_providers` names from DB), Reddit via Serper (not Tavily) for pain signals
- Post-synthesis: non-blocking upsert to `aria_properties` + auto-catalog new tech providers into `aria_tech_providers`
- Diagnostic test route: `POST /api/aria/test` — raw API calls with no Haiku, returns ground truth per step

**ARIA Intelligence Database (migration 098):**
- `aria_properties`: one row per property (upserted by every ARIA search, NEVER deleted by app). Fields: full property intel, proptech stack (gate/access/intercom/camera arrays), DM chain, behavioral_profile, pitch_strategy, `contract_expiry_year` (auto-extracted from bulk_agreements + contract_window), `sales_stage`, `sales_notes`, `assigned_rep`, `times_researched` counter
- `aria_tech_providers`: auto-growing catalog for gate/access/intercom/camera/lock/app vendors. 50+ seeded. `displacement_target` flag. `times_detected` counter increments with each ARIA search that finds them
- Future: query `?expiry_before=2027` to surface properties with agreements expiring in the next N years

### /tech Field Tool
| File | Purpose |
|------|---------|
| `app/tech/page.tsx` | All /tech screens (single large client component) |
| `lib/wiring-library.ts` | 27 devices, 19 wiring maps (static verified) |
| `components/tech/WiringDiagram.tsx` | SVG renderer + merges static + Supabase device_suggestions |
| `components/tech/CableGuide.tsx` | CAT / 2-wire series / 2-wire parallel cable guides |
| `app/api/kb/ask/route.ts` | Claude diagnostic API |
| `app/api/kb/survey-proposal/route.ts` | SOW proposal generator |
| `app/api/kb/resolve/route.ts` | Resolution capture + learning loop |

### Portal Layout
| File | Purpose |
|------|---------|
| `components/layout/Sidebar.tsx` | Navigation — add new routes here |
| `components/layout/PortalShell.tsx` | Wraps all portal pages; detects standalone (tech/proposal/approve) |
| `components/layout/NexusAssistant.tsx` | Floating AI PA — alerts + chat + **Action Engine** (ConfirmationCard, UndoToast, risk-tiered execution) |

### Nexus Action Engine
| File | Purpose |
|------|---------|
| `lib/assistant-executor.ts` | Shared executor for all 16 tools — returns `RevertPayload` for every action; fetches previous state before mutations so undo is exact |
| `app/api/assistant/execute/route.ts` | POST `{toolName, toolArgs}` → executes tool + returns `{success, message, revertPayload}` |
| `app/api/assistant/revert/route.ts` | POST `{revertPayload}` → delete (for creates) or update (for mutations) to restore prior state |
| `app/api/assistant/chat/route.ts` | Agentic loop: 16 tools (6 ops + 10 Sales/CRM), `reasoning` required on every tool, risk-tiered execution |

**Action Engine design notes (session 14):**
- **16 tools total:** create/update/complete_todo, create/reschedule/update_work_order_status + create_work_order, create_lead, update_lead_stage, assign_lead, create_opportunity, update_opportunity_stage, mark_opportunity_won (HIGH), mark_opportunity_lost (HIGH), log_crm_activity, schedule_followup, create_quote
- **Risk tiers:** Low (auto-execute + undo toast 30s) | Medium (ConfirmationCard in chat, brand blue) | High (ConfirmationCard in chat, amber)
- **Reasoning field:** every tool has `reasoning: string` (required) — Claude must explain WHY in one sentence before acting
- **ConfirmationCard:** dark navy gradient (`#0B1728`), pulsing risk-color dot, bold summary, italic reasoning snippet, Skip | Execute buttons
- **UndoToast:** amber strip above input, 30s countdown, Undo link calls `/api/assistant/revert`
- **RevertPayload:** `{ operation: 'delete', table, id }` for creates / `{ operation: 'update', table, id, data: previousValues }` for mutations

### Floor Plans & Design Tool
| File | Purpose |
|------|---------|
| `app/design/floor-plans/page.tsx` | Professional drawing platform — Fabric.js canvas, 4 tabs, 7 tools, 28 device types, camera FOV cones, rack diagrams, wire schedule, BOM |
| `app/design/system/page.tsx` | Design system tab — color/typography reference |

**Floor plan design notes (session 14 — Fabric.js platform):**
- **4 tabs:** Floor Plan (canvas) | Rack Diagram (React, not Fabric) | Wire Schedule | BOM
- **7 tool modes:** select, device, cable, fov (camera cone), text, measure, erase
- **Fabric.js dynamic import** — `await import('fabric')` inside `useEffect` only (SSR safe). `new fabric.Canvas('drawing-canvas', {...})`
- **Orthogonal cable routing:** `(x1,y1) → (midX,y1) → (midX,y2) → (x2,y2)` — mid-X L-shaped polylines
- **Camera FOV:** Fabric.js `Polygon` (triangle for standard), `Circle` (fisheye 360°)
- **Rack diagram:** pure React component `RackPanelView`, `U_HEIGHT = 36px`, 16 equipment types (NVR, switches, patch panels, ACS, controllers, UPS, PDU, etc.), dark `#0d1117` front-panel style
- **28 device types:** cameras, intercoms, access readers, gate operators, NVR/DVR, switches, UPS, patch panels, lock controllers, etc.
- **Other features:** background image import, multi-plan support, scale tool, export PNG/SVG, keyboard shortcuts (Delete, Escape, +/-), zoom/pan

### Projects / Job OS
| File | Purpose |
|------|---------|
| `app/projects/page.tsx` | Job OS with 5 views (Board/List/Gantt/Calendar/Map) — full project lifecycle for install/service/convert jobs |
| `app/api/projects/route.ts` | GET (list + filters) + POST (create job from opportunity) |
| `app/api/projects/[id]/route.ts` | GET single + PATCH + DELETE |

### Calendar
| File | Purpose |
|------|---------|
| `app/calendar/page.tsx` | Full calendar — month/week/day grid, event detail popover, right sidebar (today's schedule + open To-Dos), GCal sync status |
| `app/api/calendar/events/route.ts` | GET all events: todos, work_orders, work_order_phases, pm_schedules, gcal_events, crm_activities |
| `app/api/calendar/google/status/route.ts` | GET GCal connection status — reads `gcal_refresh_token` + `gcal_last_synced_at` from `user_settings` |
| `app/api/calendar/google/sync/route.ts` | POST: pull GCal events → `gcal_events`; push portal todos/WOs → GCal; returns `diagnostics[]` |
| `app/api/calendar/google/connect/route.ts` | OAuth redirect to Google Calendar |
| `app/api/calendar/google/callback/route.ts` | OAuth callback — stores refresh token in `user_settings.gcal_refresh_token` |

**Calendar event types + colors:**
- `todo` — brand blue `#6B7EFF`
- `work_order` — emerald `#059669`
- `work_order_phase` — orange `#C2410C`
- `pm_schedule` — teal `#0B7285`
- `gcal` — purple `#7C3AED`
- `crm_activity` — varies by activity type (call=teal, email=blue, meeting=purple, task=amber, note=slate)

**gcal_events schema (migration 053):** `start_time timestamptz`, `end_time timestamptz`, `is_all_day boolean` — NOT `start_date`/`end_date` strings. Always write timestamptz columns when upserting.

**user_settings schema (migration 053):** One row per user (`user_id` PK). GCal columns: `gcal_refresh_token TEXT`, `gcal_last_synced_at TIMESTAMPTZ`. NOT a key-value table — never query with `.eq('key', '...')`.

### Surveys
| File | Purpose |
|------|---------|
| `app/survey/page.tsx` | Survey list + detail, AI SOW + BOM, Create Quote flow |
| `app/api/surveys/route.ts` | GET + POST (Clerk auth OR x-tech-code) |
| `app/api/surveys/[id]/generate/route.ts` | Claude Haiku → SOW + BOM from devices |
| `app/api/surveys/[id]/create-quote/route.ts` | Creates quote + line items from survey |

### CRM
| File | Purpose |
|------|---------|
| `app/crm/page.tsx` | CRM dashboard — KPI sparklines, funnel bars, forecast chart, AI Deal Scores, filter bar, activity quick-actions, lead comms icons |
| `app/crm/opportunities/page.tsx` | Full opportunities list (stage filter via `?stage=` param) |
| `app/crm/opportunities/[id]/page.tsx` | Opportunity detail |
| `app/crm/leads/page.tsx` | Full leads list |
| `app/crm/leads/[id]/page.tsx` | Lead detail + assign flow |
| `app/api/crm/opportunities/route.ts` | GET (list) + POST (create) — returns `records`, `grouped`, `pipelineTotal`, `counts` |
| `app/api/crm/leads/route.ts` | GET + POST |
| `app/api/crm/activities/route.ts` | GET + POST |
| `app/api/crm/activities/[id]/route.ts` | PATCH (subject, body, type, due_at, outcome, duration_mins, completed_at / completed bool) + DELETE |
| `app/api/crm/assignable-orgs/route.ts` | Returns orgs the current user can assign leads/opps to |

**CRM design notes:**
- Open Opportunities sort: `updated_at → created_at` fallback (most recent activity first)
- AI Deal Score: deterministic from `opp.id` hash + stage band — no API call needed
- `Opportunity` interface includes `updated_at?: string` for sort
- Filter bar state is local only (Date Range, Region, Rep) — not yet wired to API filters

### Dealer Onboarding
| File | Purpose |
|------|---------|
| `app/admin/dealers/new/page.tsx` | 7-step onboarding wizard (org info → tier → NDA → relationships → commission → admin user → review) |
| `app/admin/dealers/[id]/page.tsx` | Dealer detail page — includes Compliance tab with e-sign doc cards + countersign flow |
| `app/api/admin/onboard-dealer/route.ts` | Creates org + admin user + fires NDA + Agreement signing emails via Resend |

### E-Sign / Document Compliance
| File | Purpose |
|------|---------|
| `lib/nda-template.ts` | Mutual NDA template — merge vars + `buildNdaHtml()` builder |
| `lib/agreement-template.ts` | Full Dealer & Reseller Agreement + Exhibit A — merge vars, `buildAgreementText()`, `buildAgreementVarsFromOrg()` helper |
| `app/sign/[token]/page.tsx` | Public token-based signing page — typed signature + IP capture; sends notification to rfeldman@gateguard.co on sign |
| `app/api/signatures/send/route.ts` | Creates `document_signatures` record + sends signing link via Resend (supports `org_id`) |
| `app/api/signatures/[token]/sign/route.ts` | Records counterparty signature, updates status → `counterparty_signed` |
| `app/api/signatures/countersign/route.ts` | Gate Guard countersignature — sets `countersigned_at`, `fully_executed: true` |
| `app/api/signatures/by-record/route.ts` | GET all sigs for an org: `/api/signatures/by-record?org_id=X` |

---

## CRITICAL BUILD GOTCHAS

### lucide-react Vercel cache mismatch (ALWAYS use require() for non-safe icons)

**Safe named imports** (always fine): Plus, X, Check, Clock, Calendar, Search, ChevronLeft/Right/Down/Up, Users, Mail, Phone, Wrench, Shield, Building2, MapPin, User, Settings, Home, FileText, Download, Upload, Eye, EyeOff, Loader, Loader2, RefreshCw, Save, Trash2, AlertTriangle, Info, Bell, Menu, Filter, MoreVertical, MoreHorizontal, Package, Globe, Link, Send, MessageSquare, Star, Key, Copy, ExternalLink, Wifi, CheckCircle2, XCircle, Activity, WifiOff, ArrowRight, Hash, Zap, Layers, TrendingUp, ClipboardList

**Always use require()**: Edit2, Edit3, Timer, Tag, Inbox, ArrowUpRight, ArrowLeft, Camera, DoorOpen, BookOpen, Cpu, BarChart3, DollarSign, Network, Tv, Archive, ShieldCheck, AlertCircle, Paperclip, PhoneCall, PhoneIncoming, PhoneOutgoing, Video, StickyNote, CheckSquare, Grid3X3, Truck, RotateCcw, Image, Target, Palette, Radio, GitBranch, SlidersHorizontal, Map, TrendingDown, CreditCard, Hammer, Server, Pen, Upload, ListChecks, UserCheck, Shield (when used as require), LayoutList, LayoutGrid, Flame, Copy (when used as require)

```typescript
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const { Edit2, Pen, RotateCcw, ListChecks } = require('lucide-react') as any
```

### Supabase PromiseLike vs Promise

**⚠️ THIS RULE USED TO BE WRONG AND IT CAUSED REAL DATA LOSS. Read it fully.**

The old advice here was:
```typescript
// ❌ NEVER DO THIS — the write silently never happens
void (async () => { try { await supabase.from('table').select() } catch (_) {} })()
```
That pattern was applied to ~20 API routes. **In a serverless function the promise is
abandoned the moment `NextResponse` returns** — Vercel freezes the container, so the
write only lands if it wins a race against response teardown. The `catch (_) {}` then
guarantees nobody ever finds out. This is why things "sometimes don't save."

Confirmed damage from this exact pattern: payments collected with no invoice row,
Gmail OAuth reporting "Connected!" without storing the token, PM schedules never
advancing (duplicate work orders every day), dealer commissions never created.

**The real problem** is only that a Supabase query builder is a `PromiseLike`, so
`.catch()` on it isn't a real Promise `.catch()`. **The fix is to destructure the
error, not to detach the promise:**

```typescript
// ✅ CORRECT — await it and check the error
const { data, error } = await supabase.from('table').insert(row).select().single()
if (error) return NextResponse.json({ error: error.message }, { status: 500 })
```

Rules:
1. **Always `await` a write.** No exceptions in a serverless route.
2. **Always check `error`.** A write whose failure you can't see is worse than no write.
3. If work genuinely must outlive the response, use **Inngest** (already wired —
   `inngest/`), not a detached promise.
4. `void (async () => …)()` is acceptable ONLY for a fire-and-forget **read** where a
   failure has no consequence. If it touches `.insert`/`.update`/`.delete`/`.upsert`,
   it is a bug.

### lib/current-user.ts
`getCurrentUser()` must extract `const id = user.id` before the return statement.

### Backtick template literals — `${{VAR}}` pitfall
When embedding `{{MERGE_VAR}}` placeholders inside a TypeScript backtick string, the sequence `${{` is parsed as a template interpolation start. TypeScript sees `${` and tries to evaluate `{VAR_NAME}` as an object shorthand — causing a build error.
**Fix:** escape the dollar sign: `` \${{MASTER_AGENT_OVERRIDE_AMOUNT}} `` → produces literal `${{MASTER_AGENT_OVERRIDE_AMOUNT}}` in the output string.

---

## MIGRATION RULES — ALWAYS FOLLOW

### Supabase Data API grant requirement (enforced October 30, 2026)

Every migration that runs `CREATE TABLE` **must** include an explicit GRANT block immediately after the table definition. Without it, the table won't be accessible via PostgREST, GraphQL, or `supabase-js` after October 30, 2026.

**Standard pattern — copy into every new CREATE TABLE migration:**

```sql
-- Grant Data API access (required — Supabase enforces this Oct 30 2026)
GRANT ALL ON TABLE public.new_table_name TO postgres, anon, authenticated, service_role;
```

If the table has a sequence (serial / bigserial / identity columns), also add:

```sql
GRANT ALL ON SEQUENCE public.new_table_name_id_seq TO postgres, anon, authenticated, service_role;
```

Rules:
- `ALTER TABLE` migrations do **not** need a GRANT (existing table permissions are unchanged)
- `CREATE INDEX` migrations do **not** need a GRANT
- Only `CREATE TABLE` requires it
- Always add the GRANT immediately after the CREATE TABLE statement in the same migration file

**Example — correct migration structure:**

```sql
-- Migration 095: example new table
CREATE TABLE IF NOT EXISTS public.example_table (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  created_at TIMESTAMPTZ DEFAULT now()
);

-- Grant Data API access (required — Supabase enforces this Oct 30 2026)
GRANT ALL ON TABLE public.example_table TO postgres, anon, authenticated, service_role;
```

---

## DATABASE — KEY TABLES

- `organizations` — 6-tier hierarchy: corporate → master_agent → master_dealer → (sales/install_dealer/service_dealer) → client
- `sites` — installed properties. FKs: master_dealer_id, install_dealer_id, service_dealer_id
- `quotes` + `quote_line_items` — full quote system (migration 091 adds proposal v2 fields)
- `work_orders` + `technicians` — field service
- `products` + `manual_chunks` — equipment library with vector embeddings
- `kb_articles` + `troubleshoot_sessions` + `device_suggestions` — AI diagnostic system
- `surveys` — site survey records (migration 041)
- `trinity_calls` — TRINITY voice AI call log (migration 062)
- `invoices` + `invoice_line_items` + `commission_payouts` — billing (migration 050)
- `permits` — compliance tracker (migration 052)
- `training_progress` + `dealer_scorecards` — training/scorecard (migration 021)
- `floor_plans` + `floor_plan_devices` + esign tables — Design section (migration 071)
- `service_catalog` + enrollment tables — Service Marketplace (migration 070)
- `aria_properties` — persistent property intel DB (migration 098). Never deleted by app. Upserted by every ARIA deep search. Unique on `(lower(property_name), lower(address))`. Fields: full proptech stack, DM chain, behavioral_profile, pitch_strategy, `contract_expiry_year`, `sales_stage`, `sales_notes`, `times_researched`
- `aria_tech_providers` — auto-growing gate/access/intercom/camera/lock/app/isp vendor catalog (migrations 098 + 101). 70+ seeded. `displacement_target` flag. `times_detected` counter. Category CHECK now includes `'isp'` (migration 101 extended it)
- `mdu_providers` — ISP + video provider reference table (migrations 071 + 101). 55+ seeded national/specialist/regional providers (added Hotwire, Smartaira, White Sky, Windstream, Nextlink, GoNetspeed, Sling/Philo/Fubo MDU, etc.)
- `mdu_provider_detections` — confirmed/suspected ISP/video provider at a specific property (migration 071)

---

## MIGRATION STATUS (as of Nov 2026)

> ⚠️ **Numbering:** portal 200–204 and Nexus Resident (gatecard.co `v8.31-movein`) 200–207 both target the SAME Supabase project. Table names don't clash, but numbers do. Until the monorepo merges the folders, use the next number above BOTH ranges (next free: 253) — or switch to timestamped names.

| Migration | What | Status |
|-----------|------|--------|
| 252 | Gate Watch who gets alerts — ADD-ON only: new `gate_alert_contacts` (+GRANT, RLS service-role); one-time copy of each gate's `notify_emails` / `notify_phones` into it (one row per address per property, All gates if they were on every gate). Until run, alerts use the old per-gate lists and the card says "needs 252" | ⏳ run on beta, then prod |
| 240 | Email sequences in Leads — ADD-ON only: new `lead_sequences`, `lead_sequence_steps`, `lead_sequence_runs`, `lead_sequence_sends` (+GRANT, RLS service-role only), `leads.do_not_email`; seeds 2 Gate Guard sequences ("New lead (4 emails)", "Gone quiet (3 emails)") only if missing. Until run the Sequence card says "needs migration 240" and the Leads list still loads | ⏳ run on beta, then prod |
| 239 | Outside vendors — ADD-ON only: `subcontractors.w9_on_file / rate_note / notes / qbo_vendor_id`; `work_order_subcontractors` link + progress + invoice columns (token_hash, link_expires_at, revoked_at, status, requested_date/request_status, done_note/signoff, invoice_*, job_cost_id, qb_bill_id …); `qbo_settings.vendor_account_id`; RLS policies on both tables now `TO service_role` (were any role). Until run the Vendor card says "Needs migration 239" | ✅ beta + prod (Nov 23 2026) |
| 238 | Lead status Stuck — ADD-ON only: `leads.stuck_at timestamptz`, `leads.stuck_reason text` + partial index. Until run: Open / Contacting / Lost work, Stuck says "needs migration 238" (list still loads) | ✅ beta + prod (Nov 23 2026) |
| 237 | Catalog phase 2 — ADD-ON only: `site_assets.parent_asset_id / replaced_by_asset_id / installed_part_id / qr_code` (+ unique index, every unit gets a code via `gg_unit_code()`), `wo_installed_equipment.site_asset_id`, `wo_requests.asset_id`; one-time copy of CONFIRMED job equipment into `site_assets` (links instead of copying when the property already has it; safe to re-run). Until run: no QR labels / replace tracking, the list still works | ✅ beta + prod (Nov 23 2026) |
| 236 | Catalog phase 1 — ADD-ON only: new `stock_locations`, `stock_moves`, `stock_minimums` (+GRANT, RLS service-role only) + view `stock_levels` (security_invoker); new nullable columns `work_order_parts.from_location_id / bill_to / cost_basis`, `purchase_order_items.site_id`; one-time copy of `inventory_items` counts (inventory_items untouched; safe to re-run). Until run, stock screens say "needs migration 236" and parts use the old inventory list | ✅ beta + prod (Nov 23 2026) |
| 225 | Package rooms (Part 14): `package_rooms` (site, status setup/live/offline, Jetson/controller/door-panel ids, `settings.fees`, `checklist`, `health`, `service_until`), `package_sections` (day colors + Floor/Fridge/Staff hold/Yellow, LED range, `assigned_date`), `package_sessions` (each visit: entry method, carrier, photo, boxes scanned vs seen), `packages` (unit, name, section, status, fee, `source` edge/office/test; unique live tracking per room), `package_events` (timeline), `package_exceptions` (Needs attention) + RLS service-role. Until run, the Packages tab says "needs migration 225" | ✅ run (Nov 23 2026) |
| 219 | Executive Lexi workstreams: `nexus_usage` (who opened which Nexus area — sent by `NexusHomeClient` → `/api/usage`, max 1 per area per 10 min) + `lexi_work_items` (her work list) + GRANT/RLS; `lexi_plans.workstream` (ALTER). Plans save without the column until run | ✅ run (Nov 23 2026) |
| 218 | Executive Lexi auto Scorecard: `eos_scorecard.auto_key` (ALTER) + unique index on `eos_scorecard_entries (scorecard_id, week_of)`. Seeding works without it (no auto fill until run) | ✅ run (Nov 23 2026) |
| 217 | Executive Lexi: `lexi_plans` (plans for Russel's OK, created items, outcome) + `lexi_market_notes` (daily market watch) + GRANT/RLS; `user_settings.lexi_exec_state` (ALTER). Until run, plans say "run migration 217" | ✅ run (Nov 23 2026) |
| 223 | RingCentral calls/voicemail: `ALTER TYPE message_source ADD VALUE 'phone'` (run on its own). Texts work without it; calls + voicemail are skipped until it runs | ✅ run (Nov 23 2026) |
| 222 | Nexus Mail: ALTER only — `message_channels.gmail_history_id/last_error/last_error_at`; `message_threads` snippet, last_direction/from, message_count, labels, is_archived/starred/trashed/bulk, has_attachments, snoozed_until; `messages` labels, snippet, rfc_message_id, cc_addresses, is_bulk; merges duplicate threads + drops duplicate messages, then unique indexes `(channel_id, external_thread_id)` / `(channel_id, external_message_id)`; resets history id so every mailbox re-syncs labels. Until run the inbox loads in basic mode | ✅ beta + prod (Nov 5 2026) |
| 221 | Finance recurring + bank marks: `finance_recurring` (in/out, amount, frequency weekly/biweekly/monthly/quarterly/yearly, `next_date`, `day_of_month`, tier, `match_key` = `<in|out>:<normalized payee>`, source manual/bank/settings, `active`) + `finance_txn_marks` (`txn_key` = `<QB type>:<id>` → recurring/one_time) + GRANT/RLS; copies 220's `finance_settings.recurring_costs` in once (source `settings`). Until run, the outlook falls back to the Settings list and Bank activity says "run migration 221" | ✅ run (Nov 23 2026) |
| 220 | Finance (Admin → Finance, senior admins): `finance_access` (per-person scrypt code hash, wrong-try counter + 30-min lockout, `session_nonce`), `finance_audit`, `finance_settings` (one row: cash floor, idle lock, payroll, recurring costs, collect lag), `finance_vendor_tiers` (QuickBooks vendor → must_pay / keeps_running / flexible) + GRANT/RLS service-role only. Needs 209 | ✅ run (Nov 23 2026) |
| 216 | Gate up/down: `gate_downtime` (one row per period: `kind` down = stuck open from alert until closed, blind = can't see it; partial unique open row per gate+kind) + GRANT/RLS. Until run, Gate Watch shows "needs migration 216" for uptime | ✅ run (Nov 23 2026) |
| 215 | Gate Watch: allow `gate_watch_refs.source = 'confirmed'` ("Right? Yes" answers). Code falls back to 'feedback' until run | ✅ run (Nov 23 2026) |
| 214 | Gate Watch emails: `gate_watches.notify_emails text[]` (ALTER only). info@gateguard.co always gets alerts (in code) | ✅ run (Nov 23 2026) |
| 213 | Inactive + take offline: ALTER only — `sites.inactive_at/_reason/_by, last_service_date, decommission jsonb`; `organizations.inactive_*`; `site_assets.removed_at/_to/_by, removal_wo_id, removal_photo` | ✅ run (Nov 23 2026) |
| 212 | Job texts: `wo_texts` (two-way Twilio texts per work order, unique `twilio_sid`) + GRANT/RLS | ✅ run (Nov 23 2026) |
| 211 | Lexi nightly review: `user_settings.lexi_evening_*` (on, time, days, phone, email, last_sent), `lexi_top3`, `lexi_bring_always` (ALTER only) | ✅ run (Nov 1 2026) |
| 210 | Gate Watch: `gate_watches` (config + live state), `gate_watch_refs` (taught pictures), `gate_watch_checks` (log) + GRANT/RLS. Needs `incidents` category/cause/source (167) | ✅ run (Nov 1 2026) |
| 209 | QuickBooks sync: `qbo_settings`, `qbo_sync_log`, `qbo_report_cache` (+GRANT/RLS), link columns on products/invoices/organizations/commission_payouts, `qbo_claim_sync` RPC. Needs 174 + 179 | ✅ run (Nov 1 2026) |
| 208 | Events: per-guest send log + lock + auto-send, `shift_event_dates`, `event_rollups`, `claim_campaign_step` RPCs (205–207 are Nexus Resident's numbers) | ✅ run (Nov 1 2026) |
| 204 | Events pro fields + 4 starter plans + RLS service-role-only on all event tables | ✅ run (Nov 1 2026) |
| 203 | `ai.lexi` feature (Lexi per dealer) | ✅ run (Nov 1 2026) |
| 202 | Catalog pro fields (labor_hours, unit, warranty_months, accessories) | ✅ run (Nov 1 2026) |
| 199–201 | Lexi conversations, brain/recordings, morning-brief settings | ✅ run (Nov 1 2026) |
| 177 | `client_portals.access_pin` (customer portal PIN gate, sha256 hash) | ✅ run (Nov 23 2026) |
| 176 | `gate_reboots` (per-site camera-monitored power-cycle macros) + RLS + GRANT | ✅ run (Nov 23 2026) |
| 175 | Enable RLS + service_role policy on `client_portals` (fixes Supabase rls_disabled_in_public) | ✅ run (Nov 23 2026) |
| 174 | `qbo_connection` (OAuth token store) + `organizations.qbo_customer_id` + `invoices.source` + unique idx on `qb_invoice_id` | ✅ run (Nov 23 2026) |
| 173 | `client_portals` (customer portal config: slug, modules, cameras, branding, status) | ✅ run (Nov 23 2026) |
| 172 | `profiles` FK → ON DELETE SET NULL (6 FKs) so users can be deleted | ✅ beta + prod |
| 106 | `tracker_items.data JSONB + priority TEXT + tags TEXT[]` + `tracker_dependencies` + `tracker_automations` + `tracker_activity` tables | ✅ run (Nov 23 2026) |
| 104 | `tracker_items.owner_user_id TEXT` + `due_date DATE` + indexes | ✅ beta + prod |
| 103 | `tracker_groups.entity_type TEXT` + `entity_id UUID` + DROP NOT NULL org_id + index | ✅ beta + prod |
| 101 | Expand `mdu_providers` (14 new ISP/video entries) + `aria_tech_providers` (camera/gate/isp additions) + extend category CHECK to include `'isp'` | ✅ beta + prod (run SQL patch for ISP rows) |
| 100 | `aria_properties` ROE + learning loop `*_user_verified` flags | ✅ beta + prod |
| 098 | `aria_properties` (persistent intel DB) + `aria_tech_providers` (auto-growing catalog) + RPCs | ✅ beta + prod |
| 097 | document_signatures.document_html TEXT column | ✅ beta + prod |
| 096 | organizations.entity_type TEXT column | ✅ beta + prod |
| 095b | AI agent features + dealer.feature_settings in feature_catalog (ON CONFLICT UPDATE) | ✅ beta + prod |
| 095 | feature_catalog, org_feature_flags, user_feature_access | ✅ beta + prod |
| 094 | show_leads: assigned_to_user_id, assigned_to_name, temp_hold_expires_at | ✅ beta + prod |
| 093 | technicians.tech_code column + unique index (per-tech /tech login) | ✅ beta + prod |
| 091 | Quote v2 columns (whats_included, agreement_html, attachments, signed_at, accepted_by_rep, etc.) | ✅ beta + prod |
| 071 | Floor plans + e-sign tables | Run on beta before design pages persist |
| 070 | Service catalog + enrollments | Run on beta before /services enrollment persists |
| 062 | trinity_calls | Run before /trinity data persists |
| 053 | gcal columns on user_settings | Run before Google Calendar OAuth works |
| 050-052 | Billing, site billing columns, permit documents | Run before /billing persists |
| 041-042 | Surveys + quotes enrichment | ✅ deployed |
| 021 | training_progress + dealer_scorecards | Run before /training + /scorecard live |
| 017 | org_tier enum + commission_config | MUST run on prod before dealer onboarding live |

---

## PENDING TASKS (prioritized)

### 🔴 OPEN ISSUE (carry into next session) — Brivo events not loading on portal
- **Symptom:** dashboard Event Tracker + Events page come back empty; diag showed `brivo_site_token.events` = `400 "At least one of uuid, occurredAfter, or occurredBefore must be provided"`.
- **Fix (in code, needs deploy):** `lib/brivo.ts` `listBrivoEvents()` now sends `occurredAfter`/`occurredBefore` (last 7 days, ISO 8601 **without** milliseconds — `…ssZ`). `brivoGet` forwards them.
- **To verify after deploy:** hit `…/api/portal/<slug>/diag` → `brivo_site_token.events` should be a NUMBER. If still 400, the `lib/brivo.ts` change isn't in the deploy. If a NEW error, capture it.
- Everything else (cameras, gates, billing) is confirmed working on the Marbella site.

### Audit — November 1, 2026 (all session work proofed)
Fixed: Lexi relay on/off inverted · view-only/client users could run actions via `/api/assistant/execute` · undo payloads now HMAC-signed (10-min, per user) · linked-record scope checks · job sub-routes (photos/time/comments/notify) had no ownership check · `guardWorkOrder` let anonymous + any dealer into no-company jobs (now corporate-only) · job PATCH accepted `org_id`/foreign techs · customer "Texted ✓" when Twilio failed · detached notification sends (now awaited) · duplicate review texts · calendar times 4–5 h off (UTC) · corporate CSV import could globalize a dealer's private SKU · `/api/kb/*` auth() broken by middleware bypass · Events: preview XSS, email HTML sanitized, per-guest send log + lock + batch sending (no double sends), leads used wrong owner column, role gate (no client/master-agent), link checks, atomic reschedule, ET dates.
**Done Nov 23 2026:** plain users (any role but admin / supervisor — incl. `dealer`, `agent`, corporate agents) see ONLY leads assigned to them everywhere (`/api/crm/leads`, `leadInScope`, leads dashboard, lead details, record search, alerts, Lexi `find_leads`) — **jobs stay company-wide by decision** (dealer staff run jobs not assigned to them); old floating `NexusAssistant` removed from `PortalShell` (Lexi replaces it; the component file is unused). Open: Lexi chat replies saved only at the end · Needs-a-date panel reads `/api/dispatch` (newest 300, ignores Me/Team) · 94 committed `.fuse_hidden*` files (now gitignored) · single-source plan → `claude/Audit-2026-11-01.md` in the NEXUS project.

### NEXT UP (session 18 queue, in order)
**▶ START HERE (Russel, Nov 2 2026):** on the **Systems page** (SiteCommand, per property) add a place to **set up / launch the Property Manager interface** (the `/portal/<slug>` portal: create/turn on, PIN, which cameras/gates, open it) **and manage its users + their codes** (manager logins / PINs, gate codes). Today this lives only in corporate `/admin/portals` — bring it to the property's Systems page (respect corporate-only rules for keys).
Portal Dashboard (polish) → **Sales Tab** → **rough estimator** → **Quotes** sections.
Remaining portal pages still to build in the approved style: **Doors/Gates**, **Users**, **Package Room**, **Settings** (demo-first pattern, then production).

### Completed — October 12, 2026 (session 17) — Property-Manager Ops Portal UI (approved design)
**Design language locked:** elevated glass theme — lifted graded-navy canvas + ambient depth glow, glass panels, signature brand gradient `linear-gradient(135deg,#19C8F5,#4A8CFF,#8A5CFF)` (`BRAND` in OpsShell), ring-gauge KPIs, Alarm.com-style Security hero. A merge of Brivo (data backbone) + ButterflyMX (warmth) + Alarm.com (status hero / control tiles) + PDK (device clarity). NOT Brivo-clone, NOT generic. Live clickable demo = the `ops-portal-demo` artifact (Marbella data).
- ✅ **OpsShell.tsx** — rewritten chrome: lifted bg + ambient, glass app bar, `BRAND` gradient, 60px nav rail with full IA (Dashboard · Activity · Video · Gates & Doors · Residents · Settings), personal-PIN manager sign-in, `lockdown` prop drives header badge. Exports `C` (palette) + `BRAND`.
- ✅ **DashboardClient.tsx** — approved command center: Security hero (gradient shield, health ring, subsystem dots, hold-to-lockdown + Issue pass / Open gate), ring-gauge KPIs, camera wall, Event Tracker, Gates/Packages/Network trio, **Billing & Payments**, Site Health. Live `/summary`. Lives at `/portal/<slug>/dashboard`.
- ✅ **Billing** — `lib/portal-billing.ts` + `app/api/portal/[slug]/billing/route.ts`: real open balance from `invoices`; funding-model badge (bulk vs resident); unpaid-resident list w/ Remind (mock-swappable, flagged "sample" until billing tables wired). TODO(billing) swap point in lib.
- ✅ **Events page** — `app/api/portal/[slug]/events/route.ts` (categorized Brivo events: access/denied/admin/schedule), `EventsClient.tsx` (stat cards + filter chips + search + table + per-event camera button), `app/portal/[slug]/activity/page.tsx`.
- ✅ **Cameras/Video page** — `VideoClient.tsx` + `app/portal/[slug]/video/page.tsx`: **Gate is always the large featured view**, scrollable grid of all cameras, double-click (or Rewind) → popup viewer + Eagle Eye **recorded-history** browser (`camera-history`), **black-frame detection** (client-side luminance <11 → flag "No signal" even if EEN reports online).
- ✅ **Portal root live cameras** — `app/portal/[slug]/page.tsx` now pulls real Eagle Eye camera list (no placeholder IDs that 502'd).
- ✅ **Eagle Eye refresh hardened** — `lib/eagle-eye.ts` `getSiteEagleEyeAccess`: single-flight refresh + rotation-recovery (re-reads vault on `invalid_client`) so the camera-wall burst doesn't stampede the single-use token.
- ✅ **Admin device picker** — `/admin/portals` now lists the site's real cameras + gates with per-device include toggles (migration 192 `client_portals.door_ids`; `/api/admin/portals/devices`).
- **Live slug for testing:** `supabase/provision_marbella_live.sql` → `/portal/marbella` (site `020c185f-…`), view PIN `650100`, Russel control PIN `4921`. Run on **beta** Supabase after the code deploys.
- **Migrations pending on beta/prod:** 192 (door_ids) + 173–177 + 191 (portal foundation) per earlier status.
- **Deploy note:** all of the above is on `beta` — push + redeploy, then run `provision_marbella_live.sql`. The Brivo-events OPEN ISSUE above resolves on deploy.

### Completed — July 2026 (session 16) — Customer Portal + Systems + Sales fixes
- ✅ **Brivo remote unlock FIXED** — switched `unlockBrivoDoor()` to `/access-points/{id}/activate` (admin activation, no credentialValue). Gate trigger confirmed working. See INTEGRATION GOTCHAS. Requires per-door "Control From Browser" in Brivo Account Config Tool.
- ✅ **Customer portal foundation** — `client_portals` table (173) + `CustomerPortalTemplate.tsx` (single design source of truth, steel theme matching dealer shell) + `app/portal/[slug]/page.tsx` + corporate **Customer Portals admin tool** (`/admin/portals`, site-picker provisioning) + **Phase 1 PIN gate** (migration 177, `/api/portal/[slug]/verify`, `PinGate.tsx`, admin PIN field). Decisions: per-portal PIN auth + view + safe-actions (pay/request-service) only. **Phase 2 (read-only data sections via `/api/portal/[slug]/*`) + Phase 3 (Pay + Request Service) PENDING.**
- ✅ **QBO two-way sync** — `lib/qbo.ts` (OAuth auto-refresh), connect/callback/customers/import routes, `qb-sync` uses refresh + `CustomerRef.value`; migration 174. Needs Intuit app env (`QBO_CLIENT_ID/SECRET/REDIRECT_URI`) + still owes a corporate connect UI.
- ✅ **Gate re-boot macros** — `gate_reboots` table (176) + CRUD + `GateReboots.tsx` (camera-monitored power-cycle: relay off → wait → on → Brivo open or 2nd-relay pulse). Opened as a **popup from the "Open / reset gate" quick tool** (not a full section).
- ✅ **Systems strip = live data** — `SiteCommand` now pulls Cameras (Eagle Eye), Doors/gates (Brivo), Events today (Brivo access), Site health (live camera ratio) via lazy client enrichment on top of the fast local `command-summary`. Emoji → lucide icons. `SiteCameraEvents` + `SiteActivity` auto-refresh every 20s (live).
- ✅ **Systems view widened** — `SystemsExplorer` maxWidth 1160 → 1600 (both list + detail).
- ✅ **Sales glass windows FIXED** — lead/opp windows were 500ing on a not-yet-migrated column in an explicit SELECT → popup silently never opened. Changed `lead-window` + `opportunity-window` GET to `select('*')`. Then **LeadGlassWindow action forms** (Create Opp, Add Note, Log Call, Change Status, Reassign, Follow-Up, Delete) moved from cramped inline (bottom-right of Actions column) to a **centered `fixed inset-0 z-[120]` popup**; wired the missing Log Call + Follow-Up forms. **OpportunityGlassWindow needs the same centered-popup pass (different structure).**
- ✅ **To-Dos New Task modal** — added Assignee picker (defaults to self) + Notes field (were missing).
- ✅ **User delete** — `delete_user` action + migration 172 (profiles FK ON DELETE SET NULL). Clerk is SHARED across beta+main (satellite): a user invited to main already exists on beta; run "Sync profiles" on beta to give them a profile row.
- ✅ **Security** — migration 175 enables RLS on `client_portals`. NOTE: ~60 tables have `GRANT … TO anon` but no RLS (Supabase rls_disabled_in_public). Only `sites`, `organizations`, a few `aria_*` are anon-touched; the rest are service-role-only and safe to lock. Broader RLS sweep still PENDING.
- ⏳ **PENDING:** run migrations 173–177 on beta/prod · customer portal Phase 2/3 · OpportunityGlassWindow popup pass · QBO connect UI · broader RLS sweep · PDK + ButterflyMX access-control modules (parked) · remove now-unused Brivo `credential_value` vault field.

### Completed — May 26, 2026
- ✅ NDA template (`lib/nda-template.ts`) — Mutual NDA with 4 merge vars, 3-year term, Trade Secrets survive in perpetuity
- ✅ Agreement template (`lib/agreement-template.ts`) — Full Dealer & Reseller Agreement + Exhibit A; no hardcoded prices; `buildAgreementVarsFromOrg()` auto-fills from org tier + commission config
- ✅ Dealer onboarding wizard expanded to 7 steps — added Step 3 (NDA + Agreement preview + send toggle), `entity_type` field in Step 2
- ✅ `onboard-dealer` API route upgraded — fires NDA + Agreement signing emails via Resend on dealer creation
- ✅ Compliance tab on dealer detail page — live e-sign status cards + Send / Resend / Countersign / Manual upload actions
- ✅ Sidebar gradient — Gemini-style deep radial navy-to-black glow in Sidebar.tsx
- ✅ CRM dashboard enterprise redesign — global filter bar, KPI sparklines, pipeline funnel, forecast area chart, AI Deal Scores, activity quick-actions, lead comms icons
- ✅ Quotes page enterprise redesign — KPI sparklines, bar funnel, 2-col layout (table + Deal Velocity panel), filter tabs with live counts
- ✅ Scenario Gallery (`/quotes/new`) — 6-card intent-driven gallery replacing 3-card picker; `loadTemplate()` pre-populates line item builder; `SCENARIO_TEMPLATES` + `CPQ_DEPS` at module scope
- ✅ CPQ Quote Builder (`/quotes/[id]`) — dependency engine (amber warnings for missing required items), margin engine (hardware ~47% / MRR ~75%), Internal Financial Summary sidebar (donut ring), approval gateway (Send locked below 25% margin → "Request VP Approval"), Internal/Proposal View toggle

### Completed — May 27, 2026 (session 2)
- ✅ Tactical Hub Dashboard (`app/page.tsx`) — full rewrite: 4 grouped KPI cards (Revenue & Pipeline, Ops Health, Account Growth, Critical Alerts), 3-col EOS + Team Performance section (Q2 Rocks / XP leaderboard / Active Challenges + Scorecard), All Accounts table with "+ Add to L10" row action, System & Alerts ops panel (alerts feed + quick actions + platform status), "+ Post Update" button in header
- ✅ TopBar on Quotes & Proposals page — added `<TopBar>` import + replaced inline `<h1>` header; "+ New Quote" passed via `actions` prop; `flex flex-col min-h-full` wrapper added to match site pattern
- ✅ PWA upgrade — `logo.png` resized → new `icon-192.png` + `icon-512.png`; `manifest.json` updated (name: "GateGuard Nexus", short_name: "Nexus", start_url: "/", theme_color: `#1c1917`, bg: `#F8FAFC`); `layout.tsx` updated (apple icon, appleWebApp title "Nexus", `viewportFit: 'cover'`, `maximumScale: 1`, theme color matches manifest)
- ✅ Responsive grid fixes (desktop unchanged, all via `lg:`/`sm:` prefixes) — `app/page.tsx`, `app/crm/page.tsx`, `app/quotes/page.tsx`, `app/quotes/new/page.tsx`
- ✅ Mobile dashboard fix — compact KPI card format on mobile (icon + label + primary metric + 1-line sub); secondary metrics/dividers hidden with `hidden lg:flex`; accounts table "Added" + actions columns hidden with `hidden lg:table-cell`; EOS/Team stacks single col on mobile
- ✅ Dispatch page enterprise redesign (`app/dispatch/page.tsx`) — TopBar header, `#F8FAFC` bg, portal card style, `#6B7EFF` throughout; Work Orders panel with list/board toggle (localStorage persisted); Tech Roster with leaderboard (top 3 by streak), per-tech `/tech` access codes (Generate/Regen/Copy); mobile 3-tab layout (Jobs / Schedule / Roster)
- ✅ `lib/tech-auth.ts` — shared `isTechAuthed()` helper: checks global `TECH_ACCESS_CODE` env var first, then `technicians.tech_code` in DB; all 7 `/api/kb/*` routes migrated to use it
- ✅ Migration 093 (`supabase/migrations/093_tech_code.sql`) — `technicians.tech_code TEXT` column + unique partial index; run on beta then prod
- ✅ ARIA page full redesign (`app/aria/page.tsx`) — split list+detail layout, TopBar, `#F8FAFC` bg, 4-tab detail panel (Property / Decision Maker / Intel / SCOUT), pipeline animation in right panel, mobile 4-tab + fixed bottom nav
- ✅ ARIA deep engine upgrade (`app/api/aria/research/deep/route.ts`) — Claude Sonnet synthesis, Apollo contact search, behavioral_profile + pitch_strategy + freshness_score + buying_trends output fields, graceful API fallback for all 4 new APIs
- ✅ Migration 094 (`supabase/migrations/094_aria_ownership.sql`) — `show_leads.assigned_to_user_id`, `assigned_to_name`, `temp_hold_expires_at` + indexes
- ✅ ARIA import route (`app/api/aria/searches/[id]/import/route.ts`) — stamps ownership + 7-day temp hold on every imported lead

### Completed — May 27, 2026 (session 5) — Google Calendar, Todos, Dealer Resume Flow, Email Fix
- ✅ Fixed build error: `Eye, EyeOff` moved from named imports to `require()` block in `dealers/new/page.tsx`
- ✅ Fixed build error: `auth()` → `getCurrentUser()` in `app/api/admin/users/route.ts` POST handler (auth import removed in earlier session, POST still referenced it)
- ✅ Google Calendar status route (`app/api/calendar/google/status/route.ts`) — fixed: was using KV-style `.eq('key', 'google_calendar_refresh_token')` on `user_settings`; rewrote to `.select('gcal_refresh_token, gcal_last_synced_at').eq('user_id', user.id).maybeSingle()` matching actual migration 053 schema
- ✅ Google Calendar sync route (`app/api/calendar/google/sync/route.ts`) — full rewrite fixing 3 bugs: (1) token read was KV lookup, (2) gcal_events upsert wrote `start_date`/`end_date` (columns don't exist) → now `start_time`/`end_time` timestamptz + `is_all_day`, (3) push tracking used fake KV rows → now uses `gcal_events.source_type`/`source_id`; added `diagnostics: string[]` array in response; all upserts now `await`ed with error checking; `getAccessToken()` returns descriptive `{ token, error }` object
- ✅ Calendar events route (`app/api/calendar/events/route.ts`) — fixed gcal token check (KV → column), fixed gcal_events query (`start_date` → `start_time`), added CRM activities (`crm_activities` by `due_at` range), work order phases (`work_order_phases` by `scheduled_date`), PM schedules (`pm_schedules` by `next_due_at`)
- ✅ Calendar page (`app/calendar/page.tsx`) — updated `CalendarEvent` type + `colorForType()` / `bgForType()` / `badgeLabel` / `typeLabel` for 3 new event types: `work_order_phase` (orange), `pm_schedule` (teal), `crm_activity` (violet); legend updated; "View opportunity" action button in CRM event popover
- ✅ Todos API (`app/api/todos/route.ts`) — added `unscheduled=true` param (filters `due_date IS NULL`), `limit` param; changed return to include both `{ todos: data, records: data }` keys — calendar sidebar reads `d.records`, was always empty before
- ✅ Dealer onboarding resume flow — `dealers/new/page.tsx` reads `?resume=ORG_ID` param via `useSearchParams`; `useEffect` fetches existing org + signatures and pre-fills all `WizardState` fields; auto-advances to correct incomplete step (no NDA → step 3; no parent_org_id → step 4; no commission → step 5; no agreement → step 6; no contact_email → step 7; else → step 8); loading spinner while fetching
- ✅ Dealer list page (`app/admin/dealers/page.tsx`) — last column: incomplete dealers (onboarding_complete = false) show amber "Resume →" link to `/admin/dealers/new?resume=${org.id}` instead of plain ChevronRight
- ✅ Dealer detail page (`app/admin/dealers/[id]/page.tsx`) — amber "Onboarding incomplete" banner below breadcrumb with "Resume Onboarding →" link when `!org.onboarding_complete`
- ✅ NDA template (`lib/nda-template.ts`) — full rewrite to v2: added §3 Legally Compelled Disclosure, §5 IT Backup Exception, §6 Mutual Non-Solicitation (12 months); bulleted obligations; "AS IS" disclaimer; "without the necessity of posting a bond"; state + federal venue in Fulton County; sections renumbered 1–9; merge vars unchanged
- ✅ Signatures send route (`app/api/signatures/send/route.ts`) — fixed silent email failure: (1) added RESEND_API_KEY existence check returning 503 before send attempt, (2) destructure + check `const { error: emailError } = await resend.emails.send(...)` and return 502 with descriptive message if delivery fails, (3) fixed from address `mail.gateguard.co` → `gateguard.co` (verified domain); success response now includes `email_sent: true`

### Completed — May 27, 2026 (session 4) — Dealer Onboarding Fixes + Security + Document Flow
- ✅ Feature Settings page UX redesign — replaced 3-button toggle groups with compact color-coded `<select>` dropdowns; Stripe ID / Paid / Beta collapsed into expandable ⚙ row per feature; sections now collapsible with unsaved-change count badge
- ✅ Migration 095b (`supabase/migrations/095b_ai_agent_features.sql`) — 8 AI Army agents added to `feature_catalog` (ai.aria, ai.trinity, ai.scout, ai.beacon, ai.forge, ai.atlas, ai.sage, ai.relay) + missing `dealer.feature_settings` key; uses `ON CONFLICT DO UPDATE`
- ✅ Sidebar Access Control quick-link strip — "Access Control" section with Features / Dealers / Users icon buttons, visible to corporate users only, above main nav; AI Army agents now feature-gated via `featureFlags` map; all 8 agent hrefs wired; `HREF_TO_FEATURE` updated for AI agent keys
- ✅ Migration 096 (`supabase/migrations/096_org_entity_type.sql`) — `ALTER TABLE organizations ADD COLUMN entity_type TEXT` to fix "Could not find 'entity_type' column" error in onboarding
- ✅ API security: org hierarchy scoping across 3 routes:
  - `onboard-dealer GET`: fixed `parent_id` → `parent_org_id` bug; extended auth to `master_dealer`; `TIER_RANK` map ensures callers can only see tiers strictly below their own
  - `admin/users GET`: added `getCurrentUser()` auth gate (was open to any logged-in user); non-corporate users see only users in their org + direct child orgs; pending invitations corporate-only
  - `dealers/[id] GET+PATCH`: subtree check — non-corporate blocked if requested org is not own, direct child, or grandchild
- ✅ Migration 097 (`supabase/migrations/097_sig_document_html.sql`) — `ALTER TABLE document_signatures ADD COLUMN document_html TEXT`
- ✅ NDA + Agreement editable preview in wizard (Step 3 + Step 6):
  - Effective Date field (defaults to today, editable)
  - "Preview & Edit" toggle opens full rendered document in an editable `<textarea>`; merge vars pre-filled from form data
  - Edited text passed to `/api/signatures/send` as `document_html`
  - Send route stores `document_html` in `document_signatures`
  - Sign page (`/sign/[token]`) displays `document_html` inline when no PDF URL; signer sees the exact reviewed text
- ✅ Agreement preview (Step 6) — same pattern as NDA; 28-row textarea with full Agreement + Exhibit A text

### Completed — May 27, 2026 (session 3) — Feature Flag System
- ✅ Migration 095 (`supabase/migrations/095_feature_flags.sql`) — 3 new tables: `feature_catalog` (41 seeded features), `org_feature_flags`, `user_feature_access`; all with GRANT blocks
- ✅ API: `GET/PATCH /api/admin/features` — corporate-only global catalog management (tier_defaults, paid/beta flags, Stripe ID)
- ✅ API: `GET/PATCH /api/admin/org-features/[orgId]` — per-org feature overrides with hierarchy enforcement (caller can't grant > own level)
- ✅ API: `GET/PATCH /api/admin/user-features/[userId]` — per-user feature overrides, org-capped; requires `org_id` query param
- ✅ API: `GET /api/user-features/me` — lightweight endpoint returning current user's effective `Record<featureKey, 'none'|'view'|'edit'>` for sidebar filtering; corporate users get `edit` on everything; others: tier_defaults → org_feature_flags (expires_at filtered) → user_feature_access
- ✅ Global Feature Settings (`app/admin/settings/features/page.tsx`) — GateGuard admin page; features grouped by section; per-tier access selectors (None/View/Edit); paid/beta toggles; Stripe product ID field; dirty tracking with amber dot indicators; save button with change count
- ✅ Features tab on dealer detail page (`app/admin/dealers/[id]/page.tsx`) — new `FeaturesTab` component + `'features'` tab key; calls `GET/PATCH /api/admin/org-features/[orgId]`; shows tier-inherited default, access level selector, promo toggle, expiry date, notes; dirty tracking + save
- ✅ Platform Users page upgraded (`app/admin/users/page.tsx`) — "Role & Modules" + "Feature Access" tab switcher in right panel; `FeatureAccessSelector` component caps options at org level (greyed out above cap); feature save calls `PATCH /api/admin/user-features/[userId]`
- ✅ Sidebar feature gating (`components/layout/Sidebar.tsx`) — fetches `/api/user-features/me` on mount; `isFeatureVisible()` hides items with `none` access; `HREF_TO_FEATURE` map covers all 41 features; "Feature Settings" nav item added to Dealer Network section (corporate/admin only)

**Feature hierarchy:** GateGuard sets tier_defaults in feature_catalog → org override in org_feature_flags → user override in user_feature_access. User ≤ org ≤ tier_default. MSO/Full Dealer can set ≤ their own effective level. None = hidden from sidebar entirely.

### Completed — May 27, 2026 (session 6) — ARIA Intelligence DB + Single Search Mode
- ✅ ARIA page (`app/aria/page.tsx`) — removed Base/Deep toggle; all searches always use deep route with `{ query }`; added ↺ Re-run button on SavedSearchRow; added Intel DB panel (Globe button, count badge) with search/filter + property list + sales notes editor + stage selector + Re-research button
- ✅ Migration 098 (`supabase/migrations/098_aria_intelligence_db.sql`) — `aria_properties` persistent intelligence table (never deleted, upserted on every search); `aria_tech_providers` auto-growing vendor catalog (50+ seeded); `increment_*` RPCs for atomic counters; GRANT blocks; deployed beta + prod
- ✅ `app/api/aria/properties/route.ts` — GET (paginated, filterable by stage/urgency/sara/expiry/search) + POST (batch upsert from deep route, extracts `contract_expiry_year`, auto-catalogs tech providers)
- ✅ `app/api/aria/properties/[id]/route.ts` — GET single + PATCH sales cycle fields only
- ✅ `app/api/aria/research/deep/route.ts` — post-synthesis non-blocking upsert to `aria_properties`; Executive Truth Loop (Apollo → NinjaPear Employee API validation); temporal resident review searches; vendor footprint using live DB provider names; Haiku sentiment pre-pass; accepts `{ query }` not `{ property_name }`
- ✅ `app/api/crm/activities/[id]/route.ts` — PATCH (edit subject/body/type/due_at/outcome/duration_mins/completed) + DELETE; inline edit UI on opportunity detail with complete/edit/delete icon buttons
- ✅ GCal push fix (`app/api/calendar/google/sync/route.ts`) — todos scoped to current user, per-item error capture + diagnostics, WO end time = start + 1hr (was zero-duration, rejected by Google)

### Completed — May 29, 2026 (session 7) — ARIA Engine Data Quality + API Updates
- ✅ ARIA diagnostic test route (`app/api/aria/test/route.ts`) — raw API endpoint for ground-truth auditing; no Haiku processing; returns exact API responses per step
- ✅ FCC API fix — switched from GET (405) to POST with JSON body in both engine and test route
- ✅ Apollo API fix — switched from deprecated `/mixed_people/search` (403) to `/api/v1/people/match` (name + domain enrichment); Bearer auth
- ✅ NinjaPear migration — replaced ProxyCurl (`PROXYCURL_API_KEY`) with NinjaPear Employee API (`NINJAPEAR_API_KEY`); new endpoint `nubela.co/api/v1/employee/profile`; no LinkedIn scraping
- ✅ 504 timeout fix (v6.59) — Apollo + NinjaPear + emailFormat now run in one `Promise.all` (was sequential, added ~12s)
- ✅ S0 bootstrap fix — quoted property name in search query to prevent Serper drift
- ✅ S1 unit extraction — added "N studio to" pattern to catch Northland-style press release phrasing
- ✅ S3 Reddit pain signals — switched from Tavily to Serper for Reddit (Serper indexes Reddit better)
- ✅ Phone extraction — explicit format examples added to S1 Haiku prompt

### Completed — May 29, 2026 (session 8) — ARIA v7.1: Video/ROE + Learning Loop
- ✅ ARIA engine v7.0 — full rewrite: 4-phase sequential architecture (`specific_property | city_prospect | criteria_prospect | contract_prospect`), listing sites first (Phase 1A), Phase 1B returns candidate grid for prospecting queries, Phase 2 enrichment, Phase 3 intelligence, Phase 4 Sonnet synthesis
- ✅ `app/aria/page.tsx` — candidate grid UI: `Candidate` interface, `ViewMode` type, `CandidateGrid` component (2-col desktop/1-col mobile, score circle, ISP badge, pain brief, "Research This Property →" button), `searchCandidate()` callback, updated `PHASES` labels
- ✅ ARIA engine v7.1 — Phase 2 expanded with 2 additional parallel searches:
  - Video provider search (Serper news): DirecTV, Comcast, Spectrum, Dish + live DB video provider names
  - ROE/bulk agreement search (Serper): "right of entry", "ROE agreement", "bulk agreement", expiry/renew/term signals
  - `KNOWN_VIDEO_PROVIDERS` set (16 cable/satellite/IPTV providers)
  - `fetchMduProviders()` — fetches live `mdu_providers` DB, splits video vs ISP, injects names into search queries
  - `allDbProviderNames` injected into Haiku extraction prompt as reference list
  - `Phase2Result` extended: `roe_detected`, `roe_providers`, `roe_expiry_year`
  - Haiku token budget raised to 1400; source tags `[bulk]`, `[video]`, `[roe]`, `[owner]` in snippets
  - Profile `contract_window` now prefers `roe_expiry_year` when present
- ✅ ARIA Learning Loop — every re-search on a known property enriches rather than replaces:
  - `lookupExistingProperty()` — DB lookback at start of specific_property flow, runs parallel to Phase 1A
  - Phase 1/2 pre-seeded from existing `aria_properties` record (DB fills gaps, fresh AI wins on conflicts)
  - User-verified DB fields always win over new AI results (`isp_providers_user_verified`, `roe_expiry_user_verified`, etc.)
  - `runPhase2` accepts `dbProviders` param — live MDU provider names from DB injected into searches
  - Phase 2 result merged with DB seed after completion (union arrays, prefer user-verified)
- ✅ Smart merge upsert (`app/api/aria/properties/route.ts` POST):
  - `mergeVal()`, `mergeArr()`, `mergeBulkAgreements()` helpers — never overwrite non-null with null
  - Fetches existing record first; arrays are unioned (never shrunk); bulk agreements merged by provider+service_type key
  - User-verified contact flags (`dm_name_user_verified` etc.) protect corrected contacts from AI overwrites
  - ROE fields added to upsert: `roe_detected`, `roe_providers`, `roe_expiry_year`
- ✅ Extended PATCH (`app/api/aria/properties/[id]/route.ts`):
  - Reps can now correct: `isp_providers`, `video_providers`, `roe_expiry_year`, `roe_providers`, `bulk_agreements`, `dm_name/email/phone/title`, `units`, `year_built`, `management_company`, `owner_entity`
  - Each correction sets corresponding `*_user_verified = true` flag — protected from future AI overwrites
- ✅ Migration 100 (`supabase/migrations/100_aria_roe_learning_loop.sql`) — `aria_properties`: `roe_detected`, `roe_providers`, `roe_expiry_year` + `*_user_verified` boolean flags for ISP, video, ROE, DM contact fields; 2 new indexes

### Completed — May 29, 2026 (session 10) — ARIA v7.3: Raw Content Reads + Social Search + Maps UI
- ✅ ARIA engine v7.3 (`app/api/aria/research/deep/route.ts`) — `ARIA_ENGINE_VERSION = 'v7.3'`, `maxDuration = 120`, Sonnet `max_tokens: 2800`
- ✅ **Phase 1A amenity deep read** — 3rd parallel search with `rawContent=true` targeting apartments.com/rentcafe.com amenity pages; Haiku extracts `listing_isp`, `listing_cable`, `listing_proptech[]`, `listing_bulk_detected` directly from full page text (no more 400-char snippet truncation cutting off GIGstreem/ButterflyMX etc.)
- ✅ **Phase 1A snippet cap** — standard snippets capped at 600 chars (`.slice(0, 600)`) so Haiku prompt doesn't overflow; raw amenity content passes separately at 4000 chars per page
- ✅ **dbPhase2Seed fix** — seeds ALL existing ISP/video/ROE data from DB unconditionally (was only seeding user-verified fields; root cause of GIGstreem disappearing on re-run); `roe_expiry_year` scalar still protected if `roe_expiry_user_verified = true`; listing-page ISPs/cables merged in at seed time
- ✅ **Phase 3 social search** — 5th parallel search targeting `site:reddit.com OR "Google Reviews" OR site:facebook.com OR site:yelp.com` (6 results); feeds pain signals extraction
- ✅ **Phase 3 proptech rawContent** — proptech search now `rawContent=true` with 2500 chars per result; website fetch also `rawContent=true` with 3000 chars per result
- ✅ **Listing proptech distribution** — `listing_proptech[]` brands from Phase 1A distributed into correct Phase 3 category arrays (intercoms/access_control/gate_operators/cameras etc.) before Haiku processes them
- ✅ **Parallel Haiku outreach plan** — `generateOutreachPlan()` runs via Haiku in `Promise.all` alongside Sonnet synthesis (~2s Haiku vs ~10s Sonnet = zero added latency); outreach_plan removed from Sonnet schema
- ✅ **504 fix** — `maxDuration: 60 → 120`; Sonnet tokens 3500 → 2800 (outreach plan moved to Haiku)
- ✅ **ARIA page — address moved** (`app/aria/page.tsx`) — detail header shows city/state only; full address + Google Maps iframe embed (street view capable) added to bottom of Property tab; `lat`/`lng` on `Property` interface

### Completed — May 30, 2026 (session 11) — ARIA SWR Fast-Path + Inngest Background Enrichment + Supabase Realtime + 2035 PipelinePanel
- ✅ **SWR fast-path** (`app/aria/page.tsx`) — cache check fires before full pipeline; cache hit → instant result (<200ms); stale hit → show data + fire Inngest re-enrichment; miss → full pipeline animation. State: `cacheStatus` (`fresh | stale | re-enriching | null`), `cacheAgeHours`, `propertyId`
- ✅ **Cache status badges** — TopBar shows emerald "Cached · Xh/Xd ago" (fresh), amber "Stale · Xd ago", brand-blue "Re-enriching..." with spinner (stale+enriching)
- ✅ **`/api/aria/cache` route** (`app/api/aria/cache/route.ts`) — fast Supabase lookup (<200ms); fuzzy-match logic (lastTwo/skipFirst/fullNorm patterns); full `dbRowToProspect()` mapper; 14-day freshness TTL. **Stale cache bug fixed**: always returns `{ hit: true, is_stale: boolean }` — was previously returning `{ hit: false }` for stale records, breaking the entire fast-path
- ✅ **`/api/aria/enrich` route** (`app/api/aria/enrich/route.ts`) — POST fires Inngest `aria/property.enrich` event; Clerk auth; returns `{ queued: true }`
- ✅ **Inngest background enrichment** (`inngest/functions/enrich-property.ts`) — `aria-enrich-property` function; v4 API: `triggers` array in options object (not separate 3rd arg); calls `/api/aria/research/deep` with `x-service-key` header to bypass Clerk; 90s timeout; 2 retries
- ✅ **Inngest infrastructure** — `inngest/client.ts` + `app/api/inngest/route.ts` (serves `enrichProperty`); `middleware.ts` bypasses Clerk for `/api/inngest`; Vercel integration connected (gateguard-portal only); `ARIA_SERVICE_KEY` env var added; custom production domain `portal.gateguard.co` configured in Inngest → avoids preview URL sync failure
- ✅ **Supabase Realtime subscription** (`app/aria/page.tsx`) — `useEffect` on `cacheStatus === 're-enriching'`; `postgres_changes` UPDATE subscription on `aria_properties` filtered by `id=eq.${propertyId}`; fires `applyFreshResult()` (re-fetches cache, updates UI, sets `cacheStatus → 'fresh'`); 30s fallback poll detects freshness via `cache_age_hours < 1` OR `< snapshotAgeHours - 0.5`; 3-minute hard timeout; channel cleaned up on unmount
- ✅ **`aria_properties` added to `supabase_realtime` publication** — done on prod AND beta Supabase (confirmed Nov 23 2026 — re-adding errors 42710 "already member")
- ✅ **2035 PipelinePanel redesign** (`app/aria/page.tsx`) — dark radial navy-to-black HUD background; 48px grid overlay; animated scan line; HUD corner brackets; `PIPELINE_PARTICLES` fixed array (no `Math.random()` — prevents position teleporting on re-render); central ARIA logo with 3 orbital rings at 7s/13s/21s speeds (middle: reverse, different colors); 5 phase nodes with inline gradient styles; connector beams with `aria-fill`/`aria-shimmer` animations; status pill; "Claude Sonnet · Synthesis Mode Active" footer in phase 5

### Completed — May 31, 2026 (session 12) — ARIA v7.4: Data Quality + Provider Catalog
- ✅ **ARIA engine v7.4** (`app/api/aria/research/deep/route.ts`)
- ✅ **ISP/video service-description naming guard** — `ISP_SERVICE_DESCRIPTIONS` + `VIDEO_SERVICE_DESCRIPTIONS` blocklists (25+ terms each: "Wireless High Speed Internet", "High-speed internet", "Cable TV", etc.). `filterProviderNames()` strips them post-extraction in Phase 1A and Phase 2. Both Haiku prompts updated with explicit COMPANY NAME ONLY / NEVER rules.
- ✅ **Dedicated phone search** — new `serperSearchKG()` function reads Google Knowledge Graph (`knowledgeGraph.attributes.Phone`) alongside organic results. Added as 5th parallel search in Phase 1A. Haiku prompt updated to check `[phone]` source snippets first — mandatory field.
- ✅ **Expanded `KNOWN_MDU_BULK_ISPS`** — 40+ entries: full national/regional landscape (Spectrum, AT&T, Verizon Fios, Google Fiber Webpass, Frontier, Breezeline, Windstream, Astound/RCN, DojoNetworks, Smartaira, Starry, White Sky, Boingo, Nextlink, Midco, Single Digits, GoNetspeed, etc.)
- ✅ **Expanded `KNOWN_VIDEO_PROVIDERS`** — added Dish Fiber, Sling TV, Philo, FuboTV, DirecTV dealers (CSS, ResTech, Touchstone 1, Smartaira)
- ✅ **Expanded `ispKeywords`** — DojoNetworks, Smartaira, Single Digits, White Sky, Boingo, Starry, GoNetspeed, Midco, Nextlink, MDU Datacom (up to 15 terms)
- ✅ **Phase 3 proptech search + review queries** — added Swiftlane, Kastle, Flock Safety, Eagle Eye, Rhombus, Deep Sentinel, CellGate, Verkada
- ✅ **Phase 3 proptech Haiku brand list** — full roster: Swiftlane, Kastle, DoorBird, CellGate, Rently, Flock Safety, Deep Sentinel, Stealth Monitoring, Rhombus Systems, Eagle Eye Networks, Ring for Business added to all category arrays
- ✅ **Migration 101** (`supabase/migrations/101_provider_catalog_expansion.sql`) — seeds `mdu_providers` (14 new: Hotwire, Smartaira, White Sky, Windstream, Nextlink, GoNetspeed, Lux Speed, Resound, Aeronet, OneStop, Sling/Philo/Fubo MDU); seeds `aria_tech_providers` (camera: Eagle Eye, Deep Sentinel, Flock Safety, Stealth Monitoring, Rhombus, Ring; gate: CellGate, Rently; isp: GigStreem, Hotwire, Pavlov, Smartaira, DojoNetworks, White Sky, Boingo, Single Digits, Starry, Midco, Nextlink, GoNetspeed); extends category CHECK to include `'isp'`
- ✅ **Migration 101 patch** — applied on beta + prod via Supabase SQL editor (ISP rows failed first run due to missing `'isp'` in CHECK; constraint extended + rows re-inserted)
- ✅ Middleware fix (committed `b24ceb09`) — `/api/aria/` moved from `isBypassPath` into `clerkHandler` with early `NextResponse.next()`; fixes "auth() was called but Clerk can't detect usage of clerkMiddleware()" telemetry error

### Completed — June 1, 2026 (session 13) — Nexus Tracker Phase 2: Platform-Wide Work OS

- ✅ **Migration 103** (`supabase/migrations/103_tracker_entity_embed.sql`) — `tracker_groups.entity_type TEXT` + `entity_id UUID` + `org_id DROP NOT NULL` + entity index; run on beta + prod
- ✅ **Migration 104** (`supabase/migrations/104_tracker_assignee_duedate.sql`) — `tracker_items.owner_user_id TEXT` + `due_date DATE` + indexes; run on beta + prod
- ✅ **`app/api/tracker/groups/route.ts`** — full rewrite with `ENTITY_SEEDS` map (6 entity types: work_order, opportunity, site, lead, dealer, quote); entity-filtered GET + entity-aware POST (`org_id: null` for entity boards); auto-seeds groups if none exist
- ✅ **`app/api/tracker/items/route.ts`** — added `group_ids` comma-separated param, `include_subitems` param (default excludes via `.is('parent_item_id', null)`), `owner_user_id` + `due_date` in POST body
- ✅ **`components/tracker/TrackerBoard.tsx`** — reusable light-themed board component: props `entityType?`, `entityId?`, `defaultView?`, `compact?`; board + table views; sub-items with expand/collapse; NL quick-add bar; new item modal with OrgUser picker + due date; item drawer with status quick actions + Details edit section (inline assignee + due date edit with user dropdown, overdue badge); AI TL;DR; comments; card aura system
- ✅ **`app/crm/opportunities/[id]/page.tsx`** — Tasks tab added (inside col-span-2, correct position); Create Invoice quick link in right sidebar (pre-fills opportunity_id, site_id, account, amount)
- ✅ **`app/maintenance/[id]/page.tsx`** — Tasks tab added to work order detail
- ✅ **`app/sites/[id]/page.tsx`** — Tasks tab added to site detail
- ✅ **`app/crm/leads/[id]/page.tsx`** — TrackerBoard embedded as Tasks card in left column
- ✅ **`app/api/calendar/events/route.ts`** — `tracker_task` event type added (violet `#8B5CF6`); items with due_date in range, not done/wont_fix, scoped to user or org
- ✅ **`app/calendar/page.tsx`** — `tracker_task` color/bg/label support added to calendar display

**TrackerBoard drawer Details section:**
- Assignee field: text input with OrgUser picker dropdown (fetches `/api/admin/users`); onBlur auto-patches `owner_name` + `owner_user_id`; click from list patches immediately; "Use as custom name" option for free-text assignees
- Due Date field: date input auto-patches on change; red overdue badge if past due

**Pending — run migrations on Supabase:**
- Migration 103: run on beta then prod (`ALTER TABLE tracker_groups ADD COLUMN entity_type, entity_id; DROP NOT NULL org_id`)
- Migration 104: run on beta then prod (`ALTER TABLE tracker_items ADD COLUMN owner_user_id, due_date`)


### Completed — May 29, 2026 (session 9) — ARIA v7.2: dbPhase2Seed Fix + SCOUT 6-Month Campaign
- ✅ ARIA engine v7.2 (`app/api/aria/research/deep/route.ts`):
  - **dbPhase2Seed fix** — now seeds ALL existing ISP/video/ROE data from DB on every re-search (was only seeding user-verified fields — root cause of GIGstreem disappearing on re-run). Arrays are always unioned; `roe_expiry_year` scalar still protected if `roe_expiry_user_verified = true`
  - **6-month outreach_plan** added to Sonnet tool schema — Sonnet builds a month-by-month campaign calendar using this property's actual pain signals, ROE/contract window, behavioral profile, and DM data. Fields: `month_1..month_6` (theme + actions[] + goal), `total_touches`, `primary_channel`, `key_milestone`, `expected_close_quarter`
  - **Expanded scoutQueue** — SCOUT now receives full campaign brief: `market_context` (tech_generation, replacement_window, acquisition_year, buying_trends), `connectivity` extended (video_providers, roe_detected, roe_expiry_year, contract_urgency, contract_window), `proptech` extended (intercoms, cameras, smart_locks, displacement_targets, sara_signals), `behavioral_profile`, `pitch_strategy`, `key_finding`, full `objection_flags` (ROE + acquisition), `outreach_plan`, extended `outreach_sequence` (6 touches)

### Completed — June 3, 2026 (session 15) — Nexus Glass Workflow + ARIA v8 + Jobs Glass Window
**⚠️ ALL SESSION 15 WORK IS ON `beta` ONLY. Main does not have these files.**

- ✅ **Prime Directive added to CLAUDE.md** — "So easy a 5th grader can use it" with bad/good examples
- ✅ **Patch 1 — Workbench Security** — `canViewCRM` added `isServiceDealer`; workbench scoped by `org_id`/`dealer_org_id`; `crm_activities` PATCH fixed (`updated_at` DNE, `duration_min` not `duration_mins`)
- ✅ **Patch 3 — Lead Glass Window** — `LeadGlassWindow` component; workbench lead cards clickable; `openLead()` + `closeLeadWindow()`; 5-category duplicate guard
- ✅ **Sprint 3.5 — My Leads** — workbench `myLeads` section via `profiles.id` lookup; `My Leads` tab first in workbench
- ✅ **Sprint A — Lead Workspace Actions** — `lead-window/[id]` POST: `add_note`, `log_call`, `schedule_followup`, `update_status`; `getScopedLead()` security; `onRefresh` prop
- ✅ **Sprint B — Lead → Opportunity** — `create_opportunity` action (awaited lead update + activity); `opportunity-window/[id]` GET; `OpportunityGlassWindow` component; opportunity cards clickable in workbench
- ✅ **Sprint B Polish — Auto-Open Opportunity** — all 3 cases return `opportunityId`; `onOpenOpportunity` callback; `closeLeadWindow()` + `openOpportunity()` chained
- ✅ **Sprint C — ARIA v8 Into Beta** — `app/api/aria/research/deep/route.ts` + `app/aria/page.tsx` copied from `origin/main`; all v8 tickets present; `docs/nexus/ARIA_ROUTE_MAP.md` created
- ✅ **Jobs Stage 1** — `app/api/nexus/jobs/workbench/route.ts` (5 sections, My Jobs via `assigned_to`); `app/api/nexus/jobs/job-window/[id]/route.ts` GET (site/team/tasks/checklist/notes/parts/files); `JobGlassWindow` component (emerald accent, 10 sections); Jobs tab in ActionFlowSurface
- ✅ **Jobs Stage 2** — `job-window/[id]` POST: `add_note` (wo_comments), `create_task` (todos), `schedule_visit` (WO update), `mark_complete` (WO update); `getScopedJob()` helper; `refreshOpenJob()`; 4 real action buttons + inline panels; Open Field View → `/maintenance/${job.id}`; Assign Team / Upload File disabled ("Coming in a future stage")
- ✅ **Schema confirmed from live beta DB**: `work_orders` has `org_id`, `assigned_to`, `assignee_id` — `assignee_org_id` does NOT exist. Install contractor scoping is a future TODO.
- ✅ **Nexus docs** — `docs/nexus/SESSION_15_CONTEXT.md`, `docs/nexus/SUPABASE_SCHEMA.json` (128 tables), `docs/nexus/ARIA_ROUTE_MAP.md`, `docs/nexus/PATCH_1_WORKBENCH_SECURITY.md`, `docs/nexus/PATCH_3_LEAD_GLASS_WINDOW.md`

**Beta-only key files:**
`components/nexus/ActionFlowSurface.tsx` · `components/nexus/windows/LeadGlassWindow.tsx` · `components/nexus/windows/OpportunityGlassWindow.tsx` · `components/nexus/windows/JobGlassWindow.tsx` · `app/api/nexus/opps/workbench/route.ts` · `app/api/nexus/opps/lead-window/[id]/route.ts` · `app/api/nexus/opps/opportunity-window/[id]/route.ts` · `app/api/nexus/jobs/workbench/route.ts` · `app/api/nexus/jobs/job-window/[id]/route.ts` · `app/api/nexus/flows/inbound-lead/route.ts` · `lib/current-user.ts` (canViewCRM fix)

**To start next session on beta:** `git checkout beta && git pull origin beta`

---

### Completed — June 2, 2026 (session 14) — Floor Plan Platform + PM OS + ARIA v7.6 + Nexus Action Engine

- ✅ **Floor plan platform rewrite** (`app/design/floor-plans/page.tsx`, 1,603 lines) — Fabric.js canvas drawing tool (dynamic import for SSR safety); 4 tabs (Floor Plan / Rack / Wire / BOM); 7 tool modes; 28 device types; camera FOV cones (Polygon for standard, Circle for fisheye); orthogonal cable routing (`midX` L-shape); rack diagram as pure React `RackPanelView` (1U=36px, dark front-panel); background image import; multi-plan support; export PNG; keyboard shortcuts
- ✅ **Project Management OS** (`app/tracker/page.tsx`) — full 7-view rewrite: Board, Table, Gantt (with dependencies + critical path), Calendar, Chart, Workload, Timeline; 7 view components in `components/tracker/views/`; rich column types; automation engine UI; Monday/Smartsheet-comparable
- ✅ **Migration 106** (`supabase/migrations/106_tracker_pm_os.sql`) — `tracker_items.data JSONB + priority + tags`; `tracker_dependencies`, `tracker_automations`, `tracker_activity` tables; all with GRANT blocks
- ✅ **ARIA engine v7.6** (`app/api/aria/research/deep/route.ts`) — Haiku Phase 0 query rewriting (`rewriteQuery()` → structured property/city/ISP/proptech search variants); `filterByScore()` (min 0.4 Tavily score); `deduplicateByUrl()`; `SOURCE_AUTHORITY_WEIGHTS` tagging `[AUTH:1-10]` per URL domain (fcc.gov=10, loopnet.com=8, reddit.com=3, etc.); multi-contact Apollo (top 3 parallel `Promise.all`); EDGAR ownership + last sale transaction searches in Phase 2
- ✅ **Dashboard gradient** (`app/page.tsx`) — `linear-gradient(180deg, rgba(107,126,255,0.09) 0%, rgba(107,126,255,0.03) 80px, #f8fafc 180px)` applied as inline style on outer div (Option C approved)
- ✅ **Nexus Action Engine** — 5 files:
  - `lib/assistant-executor.ts` — 16 tools, each returns exact `RevertPayload`; pre-fetches current state before mutations; low-risk execution shared between chat + execute routes
  - `app/api/assistant/execute/route.ts` — POST endpoint for confirmed medium/high risk actions
  - `app/api/assistant/revert/route.ts` — POST endpoint for 30s undo window
  - `app/api/assistant/chat/route.ts` — 16 tools with required `reasoning` field; risk-tiered loop (low=auto-execute→undo toast, medium/high=return `pendingAction`→ confirmation gate); 10 new Sales/CRM tools: create_lead, update_lead_stage, assign_lead, create_opportunity, update_opportunity_stage, mark_opportunity_won (HIGH), mark_opportunity_lost (HIGH), log_crm_activity, schedule_followup, create_quote
  - `components/layout/NexusAssistant.tsx` — ConfirmationCard (dark navy gradient, pulsing dot, reasoning snippet, Skip | Execute), UndoToast (amber strip, 30s countdown), `executeAction()`, `revertAction()`, updated ACTION_PROMPTS with Lead + Opportunity chips
- ✅ **P0 bugs fixed** — ARIA search history scoped to user; `/business/expenses` 404 resolved; Documents "New Contract" button wired (3 paths: Upload / Scratch / Template)
- ✅ **Projects page** (`app/projects/page.tsx`) — Job OS with job types (New Install / Service / Convert), 5 views, "Create Job" CTA on won opportunities
- ✅ **Research completed** — Task management competitive analysis (Monday/Asana/ClickUp/Smartsheet); Bluebeam + System Surveyor feature audit; Sequential search architecture best practices + ARIA gap analysis; AI handoff strategy (Nexus contextual prompts per page)

### Pending — Migrations to Run
- Migrations 093–104 deployed on beta + prod ✅
- **Migration 106** — tracker PM OS (`tracker_items.data/priority/tags` + `tracker_dependencies` + `tracker_automations` + `tracker_activity`): run on beta then prod

### From Platform Review Meeting (June 2026) — Prioritized Build Queue

#### 🔴 P0 — Critical Bugs
1. ✅ **ARIA search history scoped to current user** — fixed in session 13
2. ✅ **Expenses page 404** — fixed in session 13
3. ✅ **Documents "New Contract" button** — wired in session 13 (3 paths: Upload / Scratch / Template)

#### 🟠 P1 — ARIA Engine & Data Quality
4. **DM Scoring system (1–10)** — score should appear on every property card and detail view:
   - 1–3: Property phone number retrieved
   - 3–5: Onsite contact identified (manager name)
   - 5–7: Senior management info available
   - 7–9: Ownership/entity identified
   - 9–10: Full chain — phone + onsite + mgmt + ownership
5. **Primary property phone always required** — engine must return property office phone or explicitly return "No data found." Never blank. Already partially built via `serperSearchKG()` — enforce as mandatory in synthesis.
6. **Unit count always required** — same rule. "No data found" > blank.
7. **Year built, occupancy, last sale date** — these three fields must always be attempted. Return "No data found" if missing rather than omitting the field entirely. Add dedicated search step if needed.
8. **Financial & connectivity fields standardization** — define exactly what "financial" means (NOI, cap rate, last sale price, assessed value) and what "connectivity" means (ISP, bulk agreement Y/N, ROE Y/N, expiry). Populate all or say "No data found."
9. **"No data found" policy** — across all ARIA fields: if a search was attempted and returned nothing, display "No data found" not a blank cell.
10. **Prop tech inference with accuracy %** — if reviews/social mention camera issues but no brand is found, infer "Camera system (suspected, ~70% confidence)." Gate with no manufacturer → assign probability based on market share (e.g., LiftMaster 60-70% when unspecified in market). Show confidence badge on inferred data.
11. **Search filter checkboxes above Launch ARIA** — add filter chips/checkboxes above the search button: "All prop tech" (default) | "ISP/Internet" | "Cable/Video" | "Gate/Access" | "Cameras." Filters what ARIA searches for and what's highlighted in results.
12. **Sales script / cold call guide in PropTech tab** — replace generic AI recommendations with a structured cold call script based on the specific property's pain signals, tech stack, and DM profile. Junior staff script + senior reference format. Populated by ARIA synthesis from actual findings.
13. **"AR" logo box improvement** — the left-side ARIA identifier box needs visual polish (see design notes from meeting).

#### 🟡 P2 — CRM & Job Workflow (major feature)
14. **Won opportunity → Job conversion** — when an opportunity is marked "Won," a "Create Job" CTA appears. This transitions the record into a `jobs` / `projects` table (new). Job types:
    - **New Install** — full workflow: deposit → PO/procurement → assembly → schedule install → QC/handoff → final billing
    - **Service Job** — SLA-tracked, recurring, linked to a site service contract
    - **Small Install → Service** — install that converts to an ongoing service client on completion
15. **Job workflow stages** (for New Install type):
    1. Deposit collected (links to invoice)
    2. Equipment verification & procurement (PO creation, order, tracking, receive confirmation)
    3. Assembly / staging (if needed)
    4. Installation scheduled + completed
    5. QC + client handoff sign-off
    6. Final billing
16. ✅ **Projects section in nav** — built in session 14: `/projects` with 5 views, linked from won opportunities

#### 🟡 P2 — UI/UX Platform-Wide
17. **ARIA main content area theming** — lighter background in the right panel content area, possibly fading from the base color toward a very dark blue/black center to create contrast with the left bar. The tabbed section feels "clickier" (too many borders/shadows) vs the dashboard. Match dashboard card quality.
18. **Platform-wide UI audit** — full-site review to bring every page's card quality, typography, and spacing up to the level of the dashboard and left nav. Log all pages that look like they predate the design system.
19. **User permissions — prevent cross-pollination** — users must not see other users' records (especially ARIA search history). Audit all list endpoints for user/org scoping gaps.

#### 🟡 P2 — Documents & Contracts
20. **New Contract flow** — three paths from the "New Contract" button:
    - Upload existing PDF/DOCX
    - Start from scratch (blank DOCX editor or template chooser)
    - Use template (pull from NDA template, Dealer Agreement template, or custom)
    Link resulting document to the entity (site, opportunity, dealer) it was created from.

#### 🟡 P2 — Floor Plans & Design
21. ✅ **Floor plan overhaul** — built in session 14: Fabric.js platform with orthogonal routing, camera FOV cones, rack diagrams, 28 device types, BOM, wire schedule
22. **Link floor plans → system design → as-built** — a property should have one "Design" record that has three states: Floor Plan (pre-install), System Design (with device spec), As-Built (post-install confirmed). All three linked and versioned.

#### 🟢 P3 — Research & Strategy
23. ✅ **Task management competitive research** — completed session 14: Monday/Asana/ClickUp/Smartsheet audit documented
24. ✅ **AI handoff strategy** — completed session 14: Nexus contextual prompt strategy per page documented
25. ✅ **Bluebeam + System Surveyor research** — completed session 14: full feature audit documented

### Pending — CPQ Phase 2
- Add `unit_cost` column to `quote_line_items` (migration 092) — enables real margin vs. estimated
- Make margin % column editable inline per line item
- Wire up `isOptionalForClient` toggle column in builder table (`is_optional` already in DB)
- Test full scenario walkthroughs: 92 W. Paces (Multi-Family), gate-only property, device-only deal
- Interactive Public Proposal (`/quotes/[id]/proposal`) — client toggle add-ons + dynamic total recalc

### Active (in progress)
- Task #207 — Upgrade floor plans to Mapbox satellite backdrop
- Task #234 — Upgrade invoice modal: QB-style product picker + Mark as Paid

### High priority next
- Task #50 — Client portal at portal.gateguard.co/[site-slug] (property manager dashboard)
- Task #86 — Internal API Subscriptions page at `/admin/api-sources` (see ARIA_DATA_SOURCES.md on Desktop)
- Task #132 — Site Service Analytics tab on /sites/[id]
- ✅ Task #163 — NEXUS Action Engine shipped (session 14) — 16 tools, risk tiers, ConfirmationCard, undo
- Task #117 — Portal Help Center

### Pending env vars / infra
- **QuickBooks** (Admin → QuickBooks): `QBO_CLIENT_ID`, `QBO_CLIENT_SECRET`, `QBO_REDIRECT_URI` (= `https://<host>/api/integrations/quickbooks/callback`), `QBO_ENVIRONMENT` (`sandbox` until ready, then `production`), `QBO_WEBHOOK_VERIFIER` (Intuit webhook verifier token; webhook URL `https://portal.gateguard.co/api/integrations/quickbooks/webhook`, entities Invoice/Payment/Bill). Stripe webhook: add event `checkout.session.async_payment_succeeded`.
- `RESEND_API_KEY` — must be set on Vercel beta + prod for email
- `STRIPE_SECRET_KEY` + `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` — billing payment links
- `NEXT_PUBLIC_MAPBOX_TOKEN` — map/dispatch/site pins
- `TAVILY_API_KEY` — ARIA Base + Deep Intel web search
- `APOLLO_API_KEY` — ARIA Deep: contact enrichment at management company
- `PROSPEO_API_KEY` — ARIA Deep: LinkedIn email format finder
- `NINJAPEAR_API_KEY` — ARIA Deep: Employee API (formerly ProxyCurl/Nubela → NinjaPear). Person validation via name + employer_website. $50/2500 credits at nubela.co. Env var was previously PROXYCURL_API_KEY — rename in Vercel.
- `PDL_API_KEY` — ARIA Deep: behavioral/psychographic enrichment
- `SERPER_API_KEY` — ARIA Deep + web search: Google Search API via serper.dev
- `YARDI_MATRIX_*` — **PLANNED (session 16 note):** add **Yardi Matrix** as an ARIA data source. Yardi Matrix = multifamily CRE intel (unit count, ownership entity, management company, financials/NOI/cap-rate, last-sale, occupancy) — directly fills ARIA's `units`, `owner_entity`, `management_company`, financial + "no data found" gaps. Integration path depends on access method (Yardi Matrix has NO public REST API): (a) enterprise **data feed / API** → wire into `app/api/aria/research/deep/route.ts` like Apollo/Tavily behind graceful fallback + a new step; (b) **portal login only** → Chrome-automation fetch or a manual CSV export → `aria_properties` upsert. CONFIRM access method before building. Add step + `aria_test` probe once wired.

### Feature backlog
- **"Pencil In" / Draft Calendar Placeholder** — lightweight way to block time on the calendar without triggering formal workflows or sending any communications. Applies to todos, work orders (jobs), and calendar events. Key behaviors:
  - `is_draft: boolean` flag on `todos`, `work_orders`, and a new `calendar_blocks` table (for standalone placeholders with no linked record)
  - Draft items appear on the calendar in a distinct visual style (dashed border, lighter color, pencil ✏ icon)
  - Draft WOs: skips Resend dispatch notification, skips any client-facing status updates — just blocks the tech's schedule
  - Draft todos: not surfaced in "Assigned Out" view, not included in EOS scorecard counts
  - "Confirm" action on a draft item promotes it to real (triggers normal workflow from that point)
  - "Pencil In" button available from calendar quick-add bar (existing), todo creation modal, and WO creation flow
  - Migration needed: `ALTER TABLE todos ADD COLUMN is_draft BOOLEAN DEFAULT false`; `ALTER TABLE work_orders ADD COLUMN is_draft BOOLEAN DEFAULT false`; new `calendar_blocks` table for pure placeholders
- Photo evidence on work orders
- EOS persistence (Rocks/Scorecard/Issues/To-Dos → Supabase)
- LPR integration (Eagle Eye LPR → Brivo credential or gate relay)
- Site Survey photo capture per device
- Site Survey → push to quote builder
- SMS threads inside work orders (Twilio ↔ WO ID)
- Monthly client report auto-PDF
- Google Reviews post-WO SMS trigger
- Smart tester API (Fluke LINKWARE / IDEAL AnyWARE)

---

## SARA PLUS — ONE RULE

SARA Plus appears ONLY at `/migrate` (SARA Bridge wizard). **Zero other references anywhere in codebase.**
Full competitive intel (tech stack, API map, demo data schema) → CLAUDE.archive.md.

---

## AI ARMY — AGENT NAMES

ARIA (Lead Intel) · TRINITY (Voice) · SCOUT (Market) · BEACON (Client Comms) · FORGE (Quote Builder) · ATLAS (DirecTV) · SAGE (Training) · RELAY (Tier-1 Support)

Note: Voice agent is TRINITY (not ECHO). Sidebar.tsx reflects this.
