'use client'

import * as React from 'react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'

import { Activity, Playlist, Settings } from '@/components/icons'
import { Wordmark } from '@/components/wordmark'
import { ThemeToggle } from '@/components/theme-toggle'
import { TooltipProvider } from '@/components/ui/tooltip'
import { playlistsWaiting, useBridge } from '@/hooks/use-bridge'
import { useStatus } from '@/hooks/use-status'
import { formatCount } from '@/lib/format'
import { downloadsNeeded } from '@/lib/readiness'
import { cn } from '@/lib/utils'

/*
 * Three tabs are the whole app: the playlists, what has happened, and how it
 * is set up. They are always on screen: a row in the top bar on a wide
 * screen, a tab bar within thumb reach on a phone or tablet. A playlist's own
 * page belongs to Playlists, and the Apple Music sign-in to Settings.
 */
const NAV = [
  { href: '/', label: 'Playlists', icon: Playlist, also: ['/playlist'] },
  { href: '/activity', label: 'Activity', icon: Activity, also: [] },
  { href: '/settings', label: 'Settings', icon: Settings, also: ['/account'] },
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
  // Use document navigation across the stricter policy on the sign-in page.
  const NavLink = pathname === '/account' ? 'a' : Link
  // Marked in the navigation, so any screen says whether a playlist needs a visit.
  const bridge = useBridge()
  const status = useStatus()
  const toReview = playlistsWaiting(bridge.snapshot, status.data?.playlists)
  // Both lists have answered, or failed to: only then is it known whether there is a count.
  const counted = Boolean(bridge.snapshot || bridge.error) && Boolean(status.data || status.error)
  const isActive = (item: (typeof NAV)[number]) =>
    [item.href, ...item.also].some((href) =>
      href === '/' ? pathname === '/' : pathname === href || pathname.startsWith(`${href}/`),
    )

  return (
    <TooltipProvider delayDuration={300}>
      <div className="flex min-h-dvh flex-col">
        <header
          // A dark panel that floats over the page. On a very short screen, or
          // at high zoom, the bars scroll with the page so they do not take
          // most of the height.
          className="pointer-events-none sticky top-0 z-30 px-4 pb-2 short:static lg:px-6"
          style={{ paddingTop: 'calc(0.5rem + env(safe-area-inset-top))' }}
        >
          <div className="dark panel pointer-events-auto mx-auto flex h-12 w-full max-w-[68rem] items-center gap-3 pr-2 pl-4 max-[24rem]:gap-1 max-[24rem]:pl-3 sm:gap-5">
            <NavLink
              href="/"
              className="inline-flex min-h-8 shrink-0 items-center pointer-coarse:min-h-11"
            >
              <Wordmark />
            </NavLink>

            <nav aria-label="Main" className="hidden items-center gap-1.5 lg:flex">
              {NAV.map((item) => {
                const active = isActive(item)
                return (
                  <NavLink
                    key={item.href}
                    href={item.href}
                    aria-current={active ? 'page' : undefined}
                    className={cn(
                      'inline-flex h-8 items-center gap-2 rounded-sm px-3 text-footnote whitespace-nowrap transition-colors',
                      // The current page is a filled link, as strong as a main button.
                      active
                        ? 'bg-primary text-primary-foreground'
                        : 'text-muted-foreground hover:text-foreground',
                    )}
                  >
                    {item.label}
                    {item.href === '/' ? <ReviewMark count={toReview} known={counted} /> : null}
                  </NavLink>
                )
              })}
            </nav>

            <div className="ml-auto flex min-w-0 items-center gap-2 max-[24rem]:gap-1">
              <DownloaderStatus bridge={bridge} />
              <ThemeToggle />
            </div>
          </div>
        </header>

        <main
          id="content"
          // Focusable from script, so focus has somewhere to go when the
          // control that held it is removed.
          tabIndex={-1}
          className="mx-auto w-full max-w-[68rem] flex-1 px-4 lg:max-w-[71rem] pt-8 pb-28 outline-none short:pb-8 lg:px-6 lg:pt-14 lg:pb-20"
        >
          {children}
        </main>

        <nav
          aria-label="Main"
          className="pointer-events-none fixed inset-x-0 bottom-0 z-30 px-4 short:static lg:hidden"
          style={{ paddingBottom: 'calc(0.5rem + env(safe-area-inset-bottom))' }}
        >
          <ul className="dark panel pointer-events-auto grid grid-cols-3 gap-1 p-1">
            {NAV.map((item) => {
              const active = isActive(item)
              const Icon = item.icon
              return (
                <li key={item.href}>
                  <NavLink
                    href={item.href}
                    aria-current={active ? 'page' : undefined}
                    className={cn(
                      'flex h-12 flex-col items-center justify-center gap-1 rounded-sm text-caption2 -outline-offset-2',
                      // The current tab is filled, so it differs by more than text colour.
                      // Its focus ring is drawn inside it, so it takes the colour of its text.
                      active
                        ? 'bg-primary text-primary-foreground outline-primary-foreground'
                        : 'text-muted-foreground',
                    )}
                  >
                    <span className="relative">
                      <Icon className="size-5" />
                      {item.href === '/' && toReview > 0 ? (
                        <span
                          className={cn(
                            'absolute -top-0.5 -right-1.5 size-2 rounded-full bg-brand',
                            // On the filled tab the dot gets a dark edge to stand off the light fill.
                            active && 'outline-2 outline-primary-foreground',
                          )}
                          aria-hidden="true"
                        />
                      ) : null}
                    </span>
                    <span>
                      {item.label}
                      {item.href === '/' && toReview > 0 ? (
                        <span className="sr-only">
                          , {toReview} {toReview === 1 ? 'needs' : 'need'} attention
                        </span>
                      ) : null}
                    </span>
                  </NavLink>
                </li>
              )
            })}
          </ul>
        </nav>
      </div>
    </TooltipProvider>
  )
}

function ReviewMark({ count, known }: { count: number; known: boolean }) {
  // Until the count is known its place is held, so the links after this one
  // do not move when it arrives. A count known to be zero takes no room.
  if (!count) return known ? null : <span className="nav-count invisible" aria-hidden="true" />
  return (
    <span className="nav-count">
      {count}
      <span className="sr-only"> {count === 1 ? 'needs' : 'need'} attention</span>
    </span>
  )
}

/*
 * "Is it working?" answered in the top bar on every screen, as a dot and a
 * word. It links to the page where the next question gets answered.
 */
function DownloaderStatus({ bridge }: { bridge: ReturnType<typeof useBridge> }) {
  const onAccount = usePathname() === '/account'
  const { data, error, unreachable } = useStatus()

  let tone = ''
  let label = 'Connecting…'
  // What a screen under 384 px wide shows instead, so the wordmark fits beside it.
  let short = 'Connecting…'
  // Where the next question gets answered: the log, or the sign-in page.
  let target = { href: '/activity', name: 'Activity' }

  if (error) {
    // Checked first: an earlier answer still held must not be shown as current.
    tone = 'status-bad'
    // An error answer means the web UI is there, so it is not called unreachable.
    label = unreachable ? 'Web UI unreachable' : 'Status unavailable'
    short = unreachable ? 'Unreachable' : 'No status'
  } else if (data) {
    const running = data.summary.running
    const needed = downloadsNeeded(data.playlists.length, bridge)
    if (needed === undefined) {
      // Whether a downloader is needed at all is not known yet.
    } else if (!needed) {
      label = 'No downloads'
      short = 'No downloads'
    } else if (!data.downloader.alive) {
      tone = 'status-bad'
      label = 'Downloader offline'
      short = 'Offline'
    } else if (data.downloadAccount !== 'signed-in') {
      // Running, but nothing can be downloaded until the sign-in is replaced.
      tone = 'status-bad'
      label =
        data.downloadAccount === 'expired'
          ? 'Sign-in expired'
          : data.downloadAccount === 'unavailable'
            ? 'Sign-in unavailable'
            : 'Sign-in required'
      short =
        data.downloadAccount === 'unavailable'
          ? 'Unavailable'
          : data.downloadAccount === 'expired'
            ? 'Expired'
            : 'Sign in'
      target = { href: '/account', name: 'Apple Music sign-in' }
    } else if (running > 0) {
      tone = 'status-busy'
      label = `Downloading ${formatCount(running, 'playlist')}`
      short = 'Downloading'
    } else {
      tone = 'status-ok'
      label = 'Downloader ready'
      short = 'Ready'
    }
  }

  const opensAccount = !onAccount && target.href === '/account'
  const StatusLink = onAccount || opensAccount ? 'a' : Link
  // A change of status is said once, then the words are taken away again: the
  // link beside this already holds them, and they are not to be read twice.
  const [said, setSaid] = React.useState('')
  const shown = React.useRef(label)
  React.useEffect(() => {
    if (shown.current === label) return
    shown.current = label
    setSaid(label)
    const timer = setTimeout(() => setSaid(''), 5000)
    return () => clearTimeout(timer)
  }, [label])

  return (
    <>
      <StatusLink
        href={onAccount && target.href === '/account' ? '#content' : target.href}
        target={opensAccount ? '_blank' : undefined}
        rel={opensAccount ? 'noopener noreferrer' : undefined}
        // One sentence each, with no stray space before the full stop.
        aria-label={`${label.replace(/…$/, '')}. Open ${target.name}${opensAccount ? ' in a new window' : ''}.`}
        className={cn(
          // As wide as “Downloader ready” from the start, so the first answer does not resize it.
          // Under 384 px the shorter text is shown, and the width is that of “Downloading”.
          'status status-center min-h-8 min-w-[9.5rem] rounded-sm px-2.5 hover:bg-accent max-[24rem]:min-w-[6.5rem] max-[24rem]:px-1 pointer-coarse:min-h-11',
          tone,
        )}
      >
        {/* The link's name is its aria-label, the full text at every width. */}
        <span className="truncate max-[24rem]:hidden">{label}</span>
        <span className="hidden truncate max-[24rem]:block">{short}</span>
      </StatusLink>
      {/* Changes are announced from outside the link, so its name stays its text. */}
      <span role="status" className="sr-only">
        {said}
      </span>
    </>
  )
}
