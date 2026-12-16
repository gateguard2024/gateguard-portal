/**
 * middleware.ts
 *
 * Auth middleware for portal.gateguard.co
 *
 * /tech is a fully public route — Clerk never touches it.
 * The plain middleware function intercepts /tech first and returns
 * NextResponse.next() before Clerk's wrapper ever initialises.
 *
 * Everything else goes through Clerk — requires a valid session.
 */

import { NextRequest, NextFetchEvent, NextResponse } from 'next/server'
import { clerkMiddleware } from '@clerk/nextjs/server'

// Public files served from /public. These must never redirect to /sign-in,
// otherwise browsers try to parse the sign-in HTML as JSON/image/script.
function isPublicAssetPath(pathname: string): boolean {
  return (
    pathname === '/manifest.json' ||
    pathname === '/sw.js' ||
    pathname === '/favicon.ico' ||
    pathname === '/icon-192.png' ||
    pathname === '/icon-512.png' ||
    pathname === '/logo-sm.png' ||
    pathname.startsWith('/icons/') ||
    pathname.startsWith('/images/') ||
    pathname.startsWith('/fonts/')
  )
}

// Paths that bypass Clerk entirely
function isBypassPath(pathname: string): boolean {
  return (
    isPublicAssetPath(pathname) ||
    // /tech tool — field techs auth via x-tech-code header, not Clerk
    pathname.startsWith('/tech') ||
    // /api/kb/* is NOT bypassed any more: those routes accept EITHER a Clerk session
    // (portal: manual upload, find-manual, coverage…) OR x-tech-code (field tool), and
    // several call Clerk's auth(), which throws when clerkMiddleware didn't run.
    // They go through clerkHandler without a forced sign-in (see below), like /api/aria/.
    pathname.startsWith('/api/plaud/') ||
    // Client-facing quote pages ONLY — the internal builder (/quotes, /quotes/new,
    // /quotes/[id]) stays behind Clerk. Public = proposal + approve views only.
    (/^\/quotes\/[^/]+\/(proposal|approve)(\/|$)/.test(pathname)) ||
    // Public booking page (relocated from gateguard.co) — no login; books the sales calendar
    pathname.startsWith('/schedule') ||
    pathname.startsWith('/api/schedule') ||
    // Customer-facing client portal — branded per property; handles its own login
    // (the landing page) rather than the dealer /sign-in wall.
    pathname.startsWith('/portal') ||
    pathname.startsWith('/api/portal') ||
    // Public legal pages — Privacy Policy + Terms/EULA (linked from the Intuit app, no login)
    pathname.startsWith('/privacy') ||
    pathname.startsWith('/terms') ||
    // Public "find a dealer" directory — called from gateguard.co contact section
    pathname.startsWith('/api/dealers/locator') ||
    // Website lead intake — gateguard.co forms land in Nexus → Leads (source 'website')
    pathname.startsWith('/api/public/website-lead') ||
    // Conference landing page — public lead capture
    pathname.startsWith('/show') ||
    // Show lead API — called from public page
    pathname.startsWith('/api/show-lead') ||
    // NOTE: /api/crm/ was previously bypassed here — removed because it caused
    // getCurrentUser() to fall back to SYSTEM_USER for all CRM routes,
    // logging every activity under Russel's account instead of the logged-in user.
    // show_leads capture uses /api/show-lead (already bypassed above), not /api/crm/.
    // Property request portal — public form for property managers (no Clerk)
    pathname.startsWith('/request/') ||
    // Unit QR labels (/a/<code>) — public "report a problem with this unit" page (migration 237)
    pathname.startsWith('/a/') ||
    // Vendor job links (/v/<secret>) — outside vendors work one job, no login; the secret is the access (migration 239)
    pathname.startsWith('/v/') ||
    pathname.startsWith('/api/v/') ||
    // Only the form's POST is public (enforced in middleware() below). Exact path, so
    // /api/requests (the staff Requests list) still goes through Clerk.
    pathname === '/api/request' ||
    // E-sign pages — public signing UI, token IS the auth
    pathname.startsWith('/sign/') ||
    // Public signature token endpoints — GET doc info + POST sign (token-based, no Clerk)
    // /send, /countersign, /by-record, /upload all require Clerk
    // /[token]/sign, /[id]/cert are public (token/ID-based access)
    (pathname.startsWith('/api/signatures/') &&
      !['send', 'countersign', 'by-record', 'upload'].some(
        p => pathname.slice('/api/signatures/'.length).startsWith(p)
      )
    ) ||
    // Inngest webhook — event routing; platform authenticates via signing key
    pathname.startsWith('/api/inngest') ||
    // QuickBooks webhook — Intuit POST verified by intuit-signature HMAC, no Clerk session
    pathname.startsWith('/api/integrations/quickbooks/webhook') ||
    // Stripe webhook — raw HTTP POST with Stripe-Signature header, no Clerk session
    pathname.startsWith('/api/billing/webhook') ||
    // Twilio incoming-text webhook — verified via X-Twilio-Signature, no Clerk session
    pathname.startsWith('/api/webhooks/twilio') ||
    // Clerk webhook — verified via Svix signature, no Clerk session
    pathname.startsWith('/api/webhooks/clerk') ||
    // Adobe Acrobat Sign webhook — verified via X-AdobeSign-ClientId echo, no Clerk session
    pathname.startsWith('/api/adobe-sign/webhook') ||
    // Resident move-in setup — public pages + token API (token IS the auth). The staff
    // route /api/move-in/invites is NOT bypassed: it needs a Clerk session.
    pathname.startsWith('/move-in/') ||
    // One public link for the resident app (sends phones to the right store)
    pathname === '/app' ||
    // GateGuard guest pass — the 64-hex token IS the credential (lib/passes.ts).
    /^\/pass\/[a-f0-9]{64}$/.test(pathname) ||
    /^\/api\/pass\/[a-f0-9]{64}$/.test(pathname) ||
    /^\/api\/move-in\/[a-f0-9]{48}(\/|$)/.test(pathname) ||
    // Package room edge box check-in — HMAC with the room's device key IS the credential (lib/package-edge.ts).
    pathname === '/api/edge/package-room/events' ||
    // Public Nexus Document Portal — external no-login document pages (slug + token credential)
    pathname.startsWith('/document/') ||
    pathname.startsWith('/api/document/') ||
    // Auth flows
    pathname.startsWith('/sign-in') ||
    pathname.startsWith('/sign-up') ||
    pathname.startsWith('/sso-callback')
  )
}

// ── Satellite domain (one Clerk instance across beta + main) ─────────────────
// When beta runs under the PRODUCTION Clerk instance, it is a "satellite" of the
// primary domain. Set these on beta ONLY (leave unset on main):
//   NEXT_PUBLIC_CLERK_IS_SATELLITE = "true"
//   NEXT_PUBLIC_CLERK_DOMAIN       = "beta.portal.gateguard.co"
//   NEXT_PUBLIC_CLERK_SIGN_IN_URL  = "https://portal.gateguard.co/sign-in"
// Main leaves them blank and behaves exactly as before (primary domain).
const CLERK_IS_SATELLITE   = process.env.NEXT_PUBLIC_CLERK_IS_SATELLITE === 'true'
const CLERK_DOMAIN         = process.env.NEXT_PUBLIC_CLERK_DOMAIN || undefined
const CLERK_PRIMARY_SIGNIN = process.env.NEXT_PUBLIC_CLERK_SIGN_IN_URL || undefined

// Satellite mode may ONLY engage when the browser is actually on the satellite
// domain. On any other host (e.g. a Vercel preview URL like *.vercel.app) Clerk
// would otherwise try to boot in satellite mode for a domain it isn't on, and the
// sign-in page never mounts (blank login). Gating on the real request host means
// preview/other hosts fall back to plain Clerk and sign-in renders normally.
function isSatelliteHost(req: NextRequest): boolean {
  if (!CLERK_IS_SATELLITE || !CLERK_DOMAIN) return false
  const host = req.headers.get('host') || req.nextUrl.host || ''
  return host === CLERK_DOMAIN
}

// Clerk handler — only invoked for portal routes. Options are computed per-request
// so satellite config applies solely on the satellite host.
const clerkHandler = clerkMiddleware(async (auth, req) => {
  const pathname = req.nextUrl.pathname

  // ARIA API routes: Clerk initialises here so auth() calls in handlers work,
  // but we do NOT force a redirect — each handler validates auth itself.
  // This supports both portal sessions (GET routes) and server-to-server
  // service-key POSTs (deep research → /api/aria/properties upsert, Inngest).
  if (pathname.startsWith('/api/aria/')) {
    return NextResponse.next()
  }
  // Resident app API: the app sends its Clerk session as a Bearer token. Clerk is
  // initialised so auth() works, but never redirect — each route returns 401 JSON itself.
  if (pathname.startsWith('/api/mobile/')) {
    return NextResponse.next()
  }
  // Knowledge-base routes: same pattern — Clerk is available to auth(), but the
  // field tool (x-tech-code, no login) is not redirected; each handler checks access.
  if (pathname.startsWith('/api/kb/')) {
    return NextResponse.next()
  }
  // Gate Watch backup runner: called by Vercel Cron (Bearer CRON_SECRET, no session) or a
  // signed-in corporate user ("run now"). Clerk is initialised; the route checks both itself.
  if (pathname === '/api/cron/gate-watch') {
    return NextResponse.next()
  }
  // Property portal pages + APIs: managers sign in with their own PIN (no Clerk), but
  // Gate Guard staff signed in to Nexus get in too (view + Settings → managers), so
  // Clerk is initialised here to SEE a Nexus session. Never redirect — portal visitors
  // aren't Nexus users.
  if (pathname.startsWith('/portal/') || pathname.startsWith('/api/portal/')) {
    return NextResponse.next()
  }

  const { userId } = await auth()
  if (!userId) {
    // On the satellite host, sign-in lives on the PRIMARY domain; send them there
    // and bring them back. Everywhere else this is the local /sign-in as before.
    const signInUrl = isSatelliteHost(req) && CLERK_PRIMARY_SIGNIN
      ? new URL(CLERK_PRIMARY_SIGNIN)
      : new URL('/sign-in', req.url)
    signInUrl.searchParams.set('redirect_url', req.url)
    return NextResponse.redirect(signInUrl)
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
}, ((req: NextRequest): any => isSatelliteHost(req)
  ? { isSatellite: true, domain: CLERK_DOMAIN, signInUrl: CLERK_PRIMARY_SIGNIN }
  : {}))

// Plain Next.js middleware — runs before Clerk
export function middleware(req: NextRequest, event: NextFetchEvent) {
  // The public request form only submits (POST). Listing or changing requests needs a sign-in.
  if (req.nextUrl.pathname === '/api/request' && req.method !== 'POST') return clerkHandler(req, event)
  if (req.nextUrl.pathname.startsWith('/portal/') || req.nextUrl.pathname.startsWith('/api/portal/')) return clerkHandler(req, event)
  if (isBypassPath(req.nextUrl.pathname)) {
    return NextResponse.next()
  }
  return clerkHandler(req, event)
}

export const config = {
  // Note: favicon.ico must NOT be escaped — path-to-regexp does not use regex backslash syntax
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico).*)',
  ],
}
