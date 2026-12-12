'use client'

import * as React from 'react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'

import { Activity, DataTransferBoth, Playlist, Settings, User } from '@/components/icons'
import { ThemeToggle } from '@/components/theme-toggle'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useStatus } from '@/hooks/use-status'
import { formatCount, formatRelativeInline } from '@/lib/format'
import { cn } from '@/lib/utils'

/*
 * Five destinations are the whole app, so they are always on screen: a row in
 * the top bar on a wide screen, a tab bar within thumb reach on a phone or
 * tablet. There is nothing to open or collapse.
 */
const NAV = [
  { href: '/', label: 'Library', icon: Playlist },
  { href: '/sync', label: 'Playlist sync', short: 'Sync', icon: DataTransferBoth },
  { href: '/activity', label: 'Activity', icon: Activity },
  { href: '/settings', label: 'Settings', icon: Settings },
  { href: '/account', label: 'Apple Music sign-in', short: 'Sign-in', icon: User },
] as const

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname()
  const toReview = useToReview(pathname)

  // Not signed in yet: no navigation to places that would only bounce back.
  if (pathname === '/sign-in') {
    return (
      <main id="content" className="flex min-h-dvh items-center justify-center px-4 py-10">
        {children}
      </main>
    )
  }

  const isActive = (href: string) => (href === '/' ? pathname === '/' : pathname.startsWith(href))

  return (
    <TooltipProvider delayDuration={300}>
      <div className="flex min-h-dvh flex-col">
        <header
          className="sticky top-0 z-30 border-b bg-background"
          style={{ paddingTop: 'env(safe-area-inset-top)' }}
        >
          <div className="mx-auto flex h-14 w-full max-w-[68rem] items-center gap-6 px-4 lg:px-8">
            <Link href="/" className="inline-flex min-h-9 items-center text-title3 tracking-tight pointer-coarse:min-h-11" translate="no">
              Gamdl
            </Link>

            <nav aria-label="Main" className="hidden items-center gap-1 lg:flex">
              {NAV.map((item) => {
                const active = isActive(item.href)
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    aria-current={active ? 'page' : undefined}
                    className={cn(
                      'inline-flex h-9 items-center gap-2 rounded-full px-3.5 text-subhead whitespace-nowrap transition-colors',
                      // Weight marks the current page as well as the fill does.
                      active
                        ? 'bg-secondary font-medium text-foreground'
                        : 'text-muted-foreground hover:text-foreground',
                    )}
                  >
                    {item.label}
                    {item.href === '/sync' ? <ReviewMark count={toReview} /> : null}
                  </Link>
                )
              })}
            </nav>

            <div className="ml-auto flex items-center gap-2">
              <DownloaderStatus />
              <ThemeToggle />
            </div>
          </div>
        </header>

        <main
          id="content"
          className="mx-auto w-full max-w-[68rem] flex-1 px-4 pt-8 pb-28 lg:px-8 lg:pt-12 lg:pb-16"
        >
          {children}
        </main>

        <nav
          aria-label="Main"
          className="fixed inset-x-0 bottom-0 z-30 border-t bg-background lg:hidden"
          style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}
        >
          <ul className="mx-auto grid max-w-md grid-cols-5">
            {NAV.map((item) => {
              const active = isActive(item.href)
              const Icon = item.icon
              return (
                <li key={item.href}>
                  <Link
                    href={item.href}
                    aria-current={active ? 'page' : undefined}
                    className={cn(
                      'relative flex h-14 flex-col items-center justify-center gap-1 text-caption2 -outline-offset-2',
                      active ? 'text-foreground' : 'text-muted-foreground',
                    )}
                  >
                    {/* Position marks the current tab as well as colour does. */}
                    {active ? (
                      <span className="absolute inset-x-5 top-0 h-0.5 rounded-full bg-foreground" aria-hidden="true" />
                    ) : null}
                    <span className="relative">
                      <Icon className="size-5" />
                      {item.href === '/sync' && toReview > 0 ? (
                        <span className="absolute -top-0.5 -right-1.5 size-2 rounded-full bg-brand" aria-hidden="true" />
                      ) : null}
                    </span>
                    <span>
                      {'short' in item ? item.short : item.label}
                      {item.href === '/sync' && toReview > 0 ? (
                        <span className="sr-only">, {toReview} to review</span>
                      ) : null}
                    </span>
                  </Link>
                </li>
              )
            })}
          </ul>
        </nav>
      </div>
    </TooltipProvider>
  )
}

/*
 * Pairs with changes waiting or a failed check, so the daily look at any
 * screen says whether Playlist sync needs a visit. Re-read on navigation and
 * once a minute.
 */
function useToReview(pathname: string) {
  const [count, setCount] = React.useState(0)
  React.useEffect(() => {
    if (pathname === '/sign-in') return
    let live = true
    const read = async () => {
      try {
        const response = await fetch('/api/bridge', { cache: 'no-store' })
        if (!response.ok) return
        const body = (await response.json()) as {
          pairs?: { id: string; error?: string }[]
          plans?: { pairId: string; state: string; additions: unknown[]; removals: unknown[] }[]
        }
        const waiting = new Set<string>()
        for (const plan of body.plans ?? [])
          if (plan.state === 'pending' && plan.additions.length + plan.removals.length > 0) waiting.add(plan.pairId)
        for (const pair of body.pairs ?? []) if (pair.error) waiting.add(pair.id)
        if (live) setCount(waiting.size)
      } catch {
        // The status in the top bar already reports an unreachable server.
      }
    }
    void read()
    const timer = window.setInterval(() => {
      if (!document.hidden) void read()
    }, 60_000)
    return () => {
      live = false
      window.clearInterval(timer)
    }
  }, [pathname])
  return count
}

function ReviewMark({ count }: { count: number }) {
  if (!count) return null
  return (
    <span className="status status-busy tnum text-caption before:animate-none">
      {count} <span className="sr-only">to review</span>
    </span>
  )
}

/*
 * "Is it working?" answered in the top bar on every screen, as a dot and a
 * word. It links to the log, which is where the next question gets answered.
 */
function DownloaderStatus() {
  const { data, error } = useStatus()

  let tone = ''
  let label = 'Connecting…'

  if (data) {
    const running = data.summary.running
    if (!data.downloader.alive) {
      tone = 'status-bad'
      label = data.downloader.lastHeartbeat
        ? `Downloader offline, last seen ${formatRelativeInline(data.downloader.lastHeartbeat)}`
        : 'Downloader offline'
    } else if (running > 0) {
      tone = 'status-busy'
      label = `Downloading ${formatCount(running, 'playlist')}`
    } else {
      tone = 'status-ok'
      label = 'Downloader ready'
    }
  } else if (error) {
    tone = 'status-bad'
    label = 'Server unreachable'
  }

  return (
    <>
      <Link
        href="/activity"
        className={cn('status min-h-9 rounded-full px-2.5 hover:bg-accent pointer-coarse:min-h-11', tone)}
      >
        {label}
        <span className="sr-only">. Open the activity log.</span>
      </Link>
      {/* Changes are announced from outside the link, so its name stays its text. */}
      <span role="status" className="sr-only">
        {label}
      </span>
    </>
  )
}
