'use client'

/**
 * TopBrandingBar — Sticky Top Header (Spec Part 4)
 * -----------------------------------------------
 * v4.43 UPDATE.pdf A6 + crash fix:
 *   - Mobile: hamburger menu (sidebar drawer)
 *   - "Download Desktop" button: ONLY on desktop (isMobile guard + hidden md:flex)
 *   - FIXED v4.39 bug: 'isDesktop is not defined' was caused by typo.
 *     Now uses `!isMobile` consistently (single source of truth).
 *
 * Layout (left to right):
 *   [MOBILE: hamburger] [Tenant name] <flex spacer> [Download Desktop (DESKTOP ONLY)] [Subscription] [User name + role] [Logout]
 */

import { useAppStore, getRoleLabel } from '@/store/app-store'
import { LogOut, Crown, Sparkles, TrendingUp, Menu, HelpCircle } from 'lucide-react'
import { useRouter } from 'next/navigation'
import { useState, useEffect } from 'react'
import { DownloadForDesktop } from '@/components/app/download-for-desktop'
import { authFetch } from '@/lib/auth-fetch'
import { Button } from '@/components/ui/button'
import { HelpModal } from '@/components/app/help-modal'
import { onOpenHelpChat } from '@/lib/help-chat-trigger'
import { NotificationCenterButton } from '@/components/app/notification-center'

interface SubscriptionInfo {
  planName: string
  remainingHours: number
  remainingMinutes: number
  isFreeTier: boolean
  status: string
}

export function TopBrandingBar() {
  // v6.28.13: Use individual selectors to prevent cascading re-renders
  const user = useAppStore((s) => s.user)
  const tenantName = useAppStore((s) => s.tenant?.name)
  const tenantId = useAppStore((s) => s.tenant?.id)
  const logout = useAppStore((s) => s.logout)
  const setView = useAppStore((s) => s.setView)
  const sidebarOpen = useAppStore((s) => s.sidebarOpen)
  const setSidebarOpen = useAppStore((s) => s.setSidebarOpen)
  const router = useRouter()
  const [subInfo, setSubInfo] = useState<SubscriptionInfo | null>(null)
  const [isMobile, setIsMobile] = useState(false)
  const [showHelp, setShowHelp] = useState(false)
  const [helpInitialTab, setHelpInitialTab] = useState<'faq' | 'guides' | 'chat' | 'management'>('faq')

  // Detect mobile screen size — used to show hamburger menu + hide desktop-only buttons
  useEffect(() => {
    const checkMobile = () => setIsMobile(window.innerWidth < 900)
    checkMobile()
    window.addEventListener('resize', checkMobile)
    return () => window.removeEventListener('resize', checkMobile)
  }, [])

  // Keep Help & Support available from the global top-right header on desktop and mobile.
  useEffect(() => {
    const unsubscribe = onOpenHelpChat(() => {
      setHelpInitialTab('chat')
      setShowHelp(true)
    })
    return unsubscribe
  }, [])

  // v5.1: PWA install prompt handling moved to DownloadForDesktop component

  // Fetch subscription info for the badge
  useEffect(() => {
    if (!tenantId) return
    let cancelled = false
    const fetchSub = async () => {
      try {
        const res = await authFetch('/api/subscription', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'get-status', tenantId: tenantId }),
        })
        if (!res.ok) return
        const data = await res.json()
        if (cancelled) return
        setSubInfo({
          planName: data.subscription?.planName || 'FREE',
          remainingHours: data.subscription?.remainingHours ?? 0,
          remainingMinutes: data.subscription?.remainingMinutes ?? 0,
          isFreeTier: data.subscription?.isFreeTier ?? true,
          status: data.subscription?.status || 'ACTIVE',
        })
      } catch (err) {
        // Silent fail — badge will show default
      }
    }
    fetchSub()
    // v4.58: Reduced polling from 60s to 300s (5 min) — subscription badge
    // doesn't need real-time updates. Saves 1 API call per minute per user.
    // With 1000 users: 1000 req/min → 200 req/min (80% less load)
    const interval = setInterval(fetchSub, 5 * 60 * 1000)
    return () => {
      cancelled = true
      clearInterval(interval)
    }
  }, [tenantId])

  const handleLogout = () => {
    logout()
    router.refresh()
  }

  const handleSubscriptionClick = () => {
    setView('subscription')
  }

  const remainingHours = subInfo?.remainingHours ?? 0
  const remainingMinutes = subInfo?.remainingMinutes ?? 0
  const isLow = remainingHours < 10 && subInfo?.isFreeTier
  const planLabel = subInfo?.isFreeTier ? 'FREE Tier' : (subInfo?.planName || 'FREE Tier')

  return (
    <header
      className="min-h-14 w-full bg-background/85 backdrop-blur-md border-b border-border flex items-center justify-between gap-1 px-2 sm:gap-3 sm:px-6 sticky top-0 z-40 shrink-0"
      role="banner"
    >
      {/* ============= LEFT ZONE: Mobile hamburger + Tenant Name ============= */}
      <div className="flex min-w-0 flex-1 items-center gap-1.5 sm:gap-2">
        {/* Mobile-only hamburger menu — opens sidebar drawer */}
        {isMobile && (
          <Button
            variant="ghost"
            size="icon"
            className="flex-shrink-0 h-9 w-9 -ml-1"
            onClick={() => setSidebarOpen(!sidebarOpen)}
            aria-label="Open menu"
          >
            <Menu className="h-5 w-5" />
          </Button>
        )}
        <span className="min-w-0 max-w-[min(38vw,180px)] truncate text-sm font-bold tracking-tight text-foreground sm:max-w-[250px] sm:text-base">
          {tenantName || 'BizBook Pro'}
        </span>
      </div>

      {/* ============= CENTER ZONE: Clean Whitespace ============= */}
      <div className="flex-1 hidden md:block" aria-hidden="true" />

      {/* ============= RIGHT ZONE: Download Desktop (DESKTOP ONLY) + Subscription + Profile + Logout ============= */}
      <div className="flex min-w-0 shrink-0 items-center gap-0.5 sm:gap-3">
        <NotificationCenterButton compact />
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-9 w-9 shrink-0 gap-1.5 px-0 sm:w-auto sm:px-3"
          onClick={() => { setHelpInitialTab('faq'); setShowHelp(true) }}
          aria-label="Help and Support"
          title="Help & Support"
        >
          <HelpCircle className="h-4 w-4" />
          <span className="hidden sm:inline text-xs">Help</span>
        </Button>

        {/* v6.28.26: DownloadForDesktop component now handles its own visibility
            logic internally (Electron → hide, Mobile → hide, Desktop browser → show).
            No need for external isMobile / hidden md:flex guards. */}
        <DownloadForDesktop />

        {/* Subscription Badge */}
        <button
          onClick={handleSubscriptionClick}
          className={`flex shrink-0 items-center gap-1 sm:gap-2 px-1.5 sm:px-3 py-1 sm:py-1.5 rounded-full border transition-all cursor-pointer ${
            isLow
              ? 'bg-rose-50 hover:bg-rose-100 border-rose-200'
              : subInfo?.isFreeTier
              ? 'bg-amber-50 hover:bg-amber-100 border-amber-200'
              : 'bg-emerald-50 hover:bg-emerald-100 border-emerald-200'
          }`}
          title={`${planLabel} — ${remainingHours}h ${remainingMinutes}m remaining. Click to upgrade.`}
          aria-label="Subscription status — click to manage"
        >
          <span
            className={`h-1.5 w-1.5 sm:h-2 sm:w-2 rounded-full ${
              isLow ? 'bg-rose-500' : subInfo?.isFreeTier ? 'bg-amber-500' : 'bg-emerald-500'
            } animate-pulse`}
          />
          <span
            className={`text-[10px] sm:text-[11px] font-bold uppercase tracking-wide hidden sm:inline ${
              isLow ? 'text-rose-800' : subInfo?.isFreeTier ? 'text-amber-800' : 'text-emerald-800'
            }`}
          >
            {planLabel}
          </span>
          {subInfo?.isFreeTier && (
            <span className="hidden sm:inline text-[9px] sm:text-[10px] bg-amber-600 text-white font-black px-1.5 py-0.5 rounded">
              UPGRADE
            </span>
          )}
          <span className="max-w-[52px] truncate text-[10px] font-bold text-muted-foreground whitespace-nowrap sm:max-w-none sm:text-[11px]">
            <span className="sm:hidden">{remainingHours}h</span>
            <span className="hidden sm:inline">{remainingHours}h {remainingMinutes}m left</span>
          </span>
        </button>

        {/* Vertical divider */}
        <div className="h-5 w-px bg-slate-200 hidden sm:block" aria-hidden="true" />

        {/* User Profile Block */}
        <div className="hidden sm:flex flex-col text-right min-w-0" title={`Tenant: ${tenantName || 'Unknown'}`}>
          <span className="text-xs sm:text-sm font-bold text-foreground tracking-tight truncate max-w-[120px] sm:max-w-[180px]">
            {user?.name || 'Loading...'}
          </span>
          <span className="text-[9px] sm:text-[10px] font-medium text-muted-foreground uppercase tracking-wider">
            {user?.role ? getRoleLabel(user.role) : 'MAIN_ADMIN'}
          </span>
        </div>

        {/* Logout Icon Button */}
        <button
          onClick={handleLogout}
          className="p-1.5 sm:p-2 text-muted-foreground hover:text-rose-500 bg-muted hover:bg-rose-500/10 rounded-lg transition-all border border-border cursor-pointer group shrink-0"
          title="Sign Out"
          aria-label="Sign out"
        >
          <svg
            xmlns="http://www.w3.org/2000/svg"
            fill="none"
            viewBox="0 0 24 24"
            strokeWidth={2}
            stroke="currentColor"
            className="w-4 h-4 transition-transform group-hover:translate-x-0.5"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              d="M15.75 9V5.25A2.25 2.25 0 0013.5 3h-6a2.25 2.25 0 00-2.25 2.25v13.5A2.25 2.25 0 007.5 21h6a2.25 2.25 0 002.25-2.25V15M12 9l-3 3m0 0l3 3m-3-3h12.75"
            />
          </svg>
        </button>
      </div>
      <HelpModal open={showHelp} onClose={() => setShowHelp(false)} initialTab={helpInitialTab} />
    </header>
  )
}
