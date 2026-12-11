'use client'

import * as React from 'react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'

import { Activity, DataTransferBoth, Playlist, Settings, User } from '@/components/icons'
import { ThemeToggle } from '@/components/theme-toggle'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useStatus } from '@/hooks/use-status'
import { formatCount, formatRelative } from '@/lib/format'
import { cn } from '@/lib/utils'

/*
 * Five destinations are the whole app, so they are always on screen: a row in
 * the top bar on a wide screen, a tab bar within thumb reach on a phone. There
 * is nothing to open or collapse.
 */
const NAV = [
  { href: '/', label: 'Library', icon: Playlist },
  { href: '/sync', label: 'Playlist sync', short: 'Sync', icon: DataTransferBoth },
  { href: '/activity', label: 'Activity', icon: Activity },
  { href: '/settings', label: 'Settings', icon: Settings },
  { href: '/account', label: 'Account', icon: User },
] as const

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname()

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
          <div className="mx-auto flex h-14 w-full max-w-[72rem] items-center gap-6 px-4 lg:px-8">
            <Link href="/" className="-mx-1 rounded-sm px-1 text-title3 tracking-tight" translate="no">
              Gamdl
            </Link>

            <nav aria-label="Main" className="hidden items-center gap-1 md:flex">
              {NAV.map((item) => {
                const active = isActive(item.href)
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    aria-current={active ? 'page' : undefined}
                    className={cn(
                      'inline-flex h-9 items-center rounded-full px-3.5 text-subhead transition-colors duration-150',
                      active
                        ? 'bg-secondary text-foreground'
                        : 'text-muted-foreground hover:text-foreground',
                    )}
                  >
                    {item.label}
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
          className="mx-auto w-full max-w-[72rem] flex-1 px-4 pt-8 pb-28 md:pb-16 lg:px-8 lg:pt-12"
        >
          {children}
        </main>

        <nav
          aria-label="Main"
          className="fixed inset-x-0 bottom-0 z-30 border-t bg-background md:hidden"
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
                    <Icon className="size-5" />
                    {'short' in item ? item.short : item.label}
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
 * "Is it working?" answered in the top bar on every screen, as a dot and a
 * word. It links to the log, which is where the next question gets answered.
 */
function DownloaderStatus() {
  const { data } = useStatus()

  let tone = ''
  let label = 'Connecting…'
  let detail = 'Checking the downloader'

  if (data) {
    const running = data.summary.running
    if (!data.downloader.alive) {
      tone = 'status-bad'
      label = 'Downloader offline'
      detail = data.downloader.lastHeartbeat
        ? `Last seen ${formatRelative(data.downloader.lastHeartbeat)}`
        : 'It has not reported in yet'
    } else if (running > 0) {
      tone = 'status-busy'
      label = `Syncing ${formatCount(running, 'playlist')}`
      detail = data.downloader.detail || 'Downloading'
    } else {
      tone = 'status-ok'
      label = 'Downloader ready'
      detail = 'Waiting for the next scheduled check'
    }
  }

  return (
    <Link
      href="/activity"
      title={`${detail}. Open the activity log.`}
      className={cn('status min-h-9 rounded-full px-2.5 hover:bg-accent pointer-coarse:min-h-11', tone)}
    >
      {/* The live region exists before its text changes, so changes are announced. */}
      <span role="status" aria-live="polite" className="text-foreground">
        {label}
      </span>
    </Link>
  )
}
