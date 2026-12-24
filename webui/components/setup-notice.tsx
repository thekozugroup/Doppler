'use client'

import Link from 'next/link'

import { WarningCircle, WarningTriangle } from '@/components/icons'
import { Button } from '@/components/ui/button'
import type { StatusSnapshot } from '@/lib/api'
import { COOKIES_EXPIRING_DAYS, formatCount, formatRelativeInline } from '@/lib/format'
import { downloadsMatter } from '@/lib/readiness'

/*
 * The "why is it not downloading?" notice.
 *
 * Almost every support question for this stack has one of three answers: no
 * cookies, expired cookies, or the downloader container is not running. The
 * one problem that blocks everything is stated at the top of the page with the
 * fix one click away. A single playlist failing is reported on its own row,
 * not here. Nothing renders when there is nothing wrong.
 */
export function SetupNotice({ snapshot, syncs }: { snapshot: StatusSnapshot; syncs: number }) {
  const issue = firstIssue(snapshot, syncs)

  // The wrapper is always present, because a live region added together with
  // its content is not announced. It has no box of its own, so an empty one
  // takes no space in the page.
  return (
    <div role="status" className="contents">
      {issue ? <IssueBanner issue={issue} /> : null}
    </div>
  )
}

function IssueBanner({ issue }: { issue: Issue }) {
  const Icon = issue.severity === 'blocking' ? WarningCircle : WarningTriangle
  return (
    <div className="notice">
      <div className="notice-body">
        <Icon />
        <div className="min-w-0">
          <p className="notice-title">{issue.title}</p>
          <p className="notice-detail">{issue.detail}</p>
        </div>
      </div>
      {issue.href ? (
        <Button asChild variant="secondary" className="self-start sm:self-center">
          <Link href={issue.href}>{issue.action}</Link>
        </Button>
      ) : null}
    </div>
  )
}

interface Issue {
  title: string
  detail: React.ReactNode
  severity: 'blocking' | 'warning'
  href?: string
  action?: string
}

function firstIssue(snapshot: StatusSnapshot, syncs: number): Issue | null {
  const { downloader, cookies } = snapshot

  if (!downloader.alive) {
    return {
      title: 'The downloader is not responding',
      detail: downloader.lastHeartbeat ? (
        <>
          Last seen {formatRelativeInline(downloader.lastHeartbeat)}. Start it with{' '}
          <code>docker compose up -d gamdl-downloader</code>. Activity shows why it stopped.
        </>
      ) : (
        <>
          It has not reported in yet. It may still be starting. If this stays, start it with{' '}
          <code>docker compose up -d gamdl-downloader</code>.
        </>
      ),
      severity: 'blocking',
      href: '/activity',
      action: 'Open Activity',
    }
  }

  if (!downloadsMatter(snapshot.playlists.length, syncs)) return null

  if (!cookies.exists) {
    return {
      title: 'Sign-in for downloads required',
      detail:
        'Downloads from Apple Music cannot start until you upload a cookies.txt export from your browser.',
      severity: 'blocking',
      href: '/account',
      action: 'Upload cookies.txt',
    }
  }

  if (cookies.expired) {
    return {
      title: 'Sign-in for downloads expired',
      detail: `The cookies expired ${formatRelativeInline(cookies.soonestExpiry)}. Export a fresh cookies.txt to resume downloads.`,
      severity: 'blocking',
      href: '/account',
      action: 'Replace sign-in',
    }
  }

  if (
    typeof cookies.daysUntilExpiry === 'number' &&
    cookies.daysUntilExpiry < COOKIES_EXPIRING_DAYS
  ) {
    return {
      title: 'Sign-in for downloads expires soon',
      detail: `${cookies.daysUntilExpiry <= 0 ? 'The cookies expire today.' : `The cookies expire in about ${formatCount(cookies.daysUntilExpiry, 'day')}.`} Replacing them now avoids a gap in downloads.`,
      severity: 'warning',
      href: '/account',
      action: 'Replace sign-in',
    }
  }

  return null
}
