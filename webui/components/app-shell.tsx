'use client'

import * as React from 'react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'

import { Activity, DataTransferBoth, Playlist, Settings, User } from '@/components/icons'
import { ThemeToggle } from '@/components/theme-toggle'
import { TooltipProvider } from '@/components/ui/tooltip'
import { pairsToReview, useBridge } from '@/hooks/use-bridge'
import { useStatus } from '@/hooks/use-status'
import { formatCount } from '@/lib/format'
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

  // Not signed in yet: no navigation to places that would only bounce back,
  // and nothing that reads data.
  if (pathname === '/sign-in') {
    return (
      <main id="content" className="flex min-h-dvh items-center justify-center px-4 py-10">
        {children}
      </main>
    )
  }

  return <Frame pathname={pathname}>{children}</Frame>
}

function Frame({ pathname, children }: { pathname: string; children: React.ReactNode }) {
  // Marked in the navigation, so any screen says whether Playlist sync needs a visit.
  const toReview = pairsToReview(useBridge().snapshot)
  const isActive = (href: string) => (href === '/' ? pathname === '/' : pathname.startsWith(href))

  return (
    <TooltipProvider delayDuration={300}>
      <div className="flex min-h-dvh flex-col">
        <header
          // On a very short screen, or at high zoom, the bars scroll with the page
          // so they do not take most of the height.
          className="sticky top-0 z-30 border-b bg-background short:static"
          style={{ paddingTop: 'env(safe-area-inset-top)' }}
        >
          <div className="mx-auto flex h-14 w-full max-w-[68rem] items-center gap-3 px-4 sm:gap-6 lg:px-8">
            <Link
              href="/"
              className="inline-flex min-h-9 items-center text-title3 tracking-tight pointer-coarse:min-h-11"
              translate="no"
            >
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

            <div className="ml-auto flex min-w-0 items-center gap-2">
              <DownloaderStatus />
              <ThemeToggle />
            </div>
          </div>
        </header>

        <main
          id="content"
          // Focusable from script, so focus has somewhere to go when the
          // control that held it is removed.
          tabIndex={-1}
          className="mx-auto w-full max-w-[68rem] flex-1 outline-none px-4 pt-8 pb-28 short:pb-8 lg:px-8 lg:pt-12 lg:pb-16"
        >
          {children}
        </main>

        <nav
          aria-label="Main"
          className="fixed inset-x-0 bottom-0 z-30 border-t bg-background short:static lg:hidden"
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
                      <span
                        className="absolute inset-x-5 top-0 h-0.5 rounded-full bg-foreground"
                        aria-hidden="true"
                      />
                    ) : null}
                    <span className="relative">
                      <Icon className="size-5" />
                      {item.href === '/sync' && toReview > 0 ? (
                        <span
                          className="absolute -top-0.5 -right-1.5 size-2 rounded-full bg-brand"
                          aria-hidden="true"
                        />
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

function ReviewMark({ count }: { count: number }) {
  if (!count) return null
  return (
    <span className="nav-count">
      {count}
      <span className="sr-only"> to review</span>
    </span>
  )
}

/*
 * "Is it working?" answered in the top bar on every screen, as a dot and a
 * word. It links to the page where the next question gets answered.
 */
function DownloaderStatus() {
  const { data, error, unreachable } = useStatus()

  let tone = ''
  let label = 'Connecting…'
  // Where the next question gets answered: the log, or the sign-in page.
  let target = { href: '/activity', name: 'the activity log' }

  if (error) {
    // Checked first: an earlier answer still held must not be shown as current.
    tone = 'status-bad'
    // An error answer means the web UI is there, so it is not called unreachable.
    label = unreachable ? 'Web UI unreachable' : 'Status unavailable'
  } else if (data) {
    const running = data.summary.running
    if (!data.downloader.alive) {
      tone = 'status-bad'
      label = 'Downloader offline'
    } else if (!data.cookies.exists || data.cookies.expired) {
      // Running, but nothing can be downloaded until the sign-in is replaced.
      tone = 'status-bad'
      label = data.cookies.exists ? 'Sign-in expired' : 'Sign-in required'
      target = { href: '/account', name: 'Apple Music sign-in' }
    } else if (running > 0) {
      tone = 'status-busy'
      label = `Downloading ${formatCount(running, 'playlist')}`
    } else {
      tone = 'status-ok'
      label = 'Downloader ready'
    }
  }

  return (
    <>
      <Link
        href={target.href}
        className={cn(
          'status status-center min-h-9 min-w-0 rounded-full px-2.5 hover:bg-accent pointer-coarse:min-h-11',
          tone,
        )}
      >
        <span className="truncate">{label}</span>
        <span className="sr-only">. Open {target.name}.</span>
      </Link>
      {/* Changes are announced from outside the link, so its name stays its text. */}
      <span role="status" className="sr-only">
        {label}
      </span>
    </>
  )
}
