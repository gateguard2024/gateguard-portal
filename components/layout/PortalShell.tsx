'use client'

/**
 * PortalShell — conditionally renders the dealer portal sidebar + chrome.
 *
 * Routes that start with /tech, /aria, /sign, or Nexus get a clean full-screen shell
 * with no sidebar and no portal nav. Everything else gets the full portal layout.
 *
 * This lives in the root layout so Next.js only has one <html>/<body> pair,
 * which is required by the App Router.
 */

import { usePathname } from 'next/navigation'
import { ThemeProvider } from 'next-themes'
import { Sidebar }          from '@/components/layout/Sidebar'
import { GlassNavDrawer }   from '@/components/layout/GlassNavDrawer'
import { AddToL10Button }   from '@/components/layout/AddToL10Button'
import { MobileNav }        from '@/components/layout/MobileNav'
import { AdminLauncher }    from '@/components/layout/AdminLauncher'

export function PortalShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname()
  const isTech       = pathname.startsWith('/tech')
  const isAria       = pathname.startsWith('/aria')
  const isSign       = pathname.startsWith('/sign')
  const isDocument   = pathname.startsWith('/document/')
  const isNexus      = pathname === '/' || pathname.startsWith('/opps')
  const isCmms       = pathname.startsWith('/cmms')   // Operations Hub — glass, full-screen
  const isSchedule   = pathname.startsWith('/schedule') // public booking page — no chrome
  const isLog        = pathname.startsWith('/log')      // Quick Log — phone-first PWA capture
  const isTrash      = pathname.startsWith('/trash')    // Deleted Items — glass recycle bin
  const isDesignStudio = pathname.startsWith('/design/studio') // rebuilt design tool — glass, full-screen
  const isDesignCanvas = pathname.startsWith('/design/floor-plans') // evolved design tool — full-screen, own rail
  const isPortal     = pathname.startsWith('/portal') // customer-facing client portal — branded, standalone
  const isLegal      = pathname.startsWith('/privacy') || pathname.startsWith('/terms') // public legal pages
  const isMoveIn     = pathname.startsWith('/move-in/') || pathname === '/app' || pathname.startsWith('/pass/') // resident move-in, app link, guest pass — public, own chrome
  const isDealerAdmin = pathname.startsWith('/admin/dealers') // dealer network — steel, full-screen, own chrome
  // Public no-login pages people reach from a link or QR code — never show Nexus chrome:
  // unit QR label (/a/), outside-vendor job link (/v/), property service request form (/request/)
  const isPublicLink = pathname.startsWith('/a/') || pathname.startsWith('/v/') || pathname.startsWith('/request/')
  // Proposal + approve pages, signing links, and the public document portal are
  // customer-facing — no sidebar, no portal chrome, no auth wall
  const isStandalone = isTech || isAria || isSign || isDocument || isNexus || isCmms || isSchedule || isLog || isDesignStudio || isDesignCanvas || isPortal || isLegal || isDealerAdmin || isMoveIn || isPublicLink
    // Proposal builder + the public proposal/approve pages run full-screen, no sidebar.
    || /^\/quotes\/[^/]+(\/proposal|\/approve|\/build|\/partnership|\/agreement)(\/|$)/.test(pathname)
    // Survey record editor + the public survey document run full-screen, no sidebar.
    || /^\/survey\/[^/]+(\/record|\/document)(\/|$)/.test(pathname)
  const isFullGlass = isAria || isDesignStudio || isDesignCanvas  // 100dvh flex-column, own internal scroll

  // Standalone: full-screen, no portal chrome
  if (isStandalone) {
    return (
      <div style={{
        // NB: use vh, not dvh — the desktop webview doesn't resolve dvh, which
        // collapsed the height context and let full-screen tools (design canvas)
        // grow the whole page instead of scrolling their inner panels.
        minHeight: '100vh',
        height: isFullGlass ? '100vh' : undefined,
        display: isFullGlass ? 'flex' : undefined,
        flexDirection: isFullGlass ? 'column' : undefined,
        overflow: isFullGlass ? 'hidden' : undefined,
        background: isTech ? '#F1F5F9' : isNexus || isFullGlass || isSign || isDocument ? 'transparent' : '#ffffff',
        overscrollBehavior: 'none',
      }}>
        {/* No admin launcher on the public booking page (prospect-facing) */}
        {!isSchedule && !isPublicLink && <AdminLauncher />}
        {/* Full-glass pages (ARIA) render outside the sidebar — give them the main
            nav as a left-edge slide-out drawer so it's always one click away. */}
        {isAria && <GlassNavDrawer />}
        {children}
      </div>
    )
  }

  // Portal: sidebar + main content area
  return (
    <ThemeProvider attribute="class" defaultTheme="light" forcedTheme="light" disableTransitionOnChange>
      <div className="flex h-screen overflow-hidden relative">
        <div className="gate-bg-layer" aria-hidden="true" />
        <AdminLauncher />

        {/* Sidebar — hidden on mobile, always visible md+ */}
        <div className="hidden md:block flex-shrink-0">
          <Sidebar />
        </div>

        {/* Main content — full width on mobile, offset by sidebar on md+ */}
        {/* pb clears the fixed mobile bottom nav (MobileNav = 56px + safe-area
            inset). A flat pb-16 ignored the home-indicator inset, so the last
            rows hid behind the bar on notched phones. Include the inset. */}
        <main className="portal-main flex-1 flex flex-col md:ml-0 overflow-y-auto min-w-0 transition-all duration-200 relative z-10 pb-[calc(4rem_+_env(safe-area-inset-bottom))] md:pb-0">
          {children}
        </main>

        {/* Ambient EOS L10 button — floats on every portal page (desktop only) */}
        <div className="hidden md:block">
          <AddToL10Button />
        </div>

        {/* Mobile bottom tab bar — only shown on mobile */}
        <MobileNav />
      </div>
    </ThemeProvider>
  )
}
