'use client'

import Link from 'next/link'

import { WarningCircle, WarningTriangle } from '@/components/icons'
import { Button } from '@/components/ui/button'
import type { StatusSnapshot } from '@/lib/api'
import { formatCount, formatRelativeInline } from '@/lib/format'

/*
 * The "why isn't it downloading?" banner.
 *
 * Almost every support question for this stack has one of three answers: no
 * cookies, expired cookies, or the downloader container is not running. The
 * one problem that blocks everything is stated at the top of the page with the
 * fix one click away. A single playlist failing is reported on its own row,
 * not here. Nothing renders when there is nothing wrong.
 */
export function SetupChecklist({ snapshot }: { snapshot: StatusSnapshot }) {
  const issue = firstIssue(snapshot)

  // The wrapper is always present. A live region inserted into the DOM in the
  // same mutation as its content is not announced — screen readers only report
  // changes to regions that already existed.
  return (
    <div role="status" aria-live="polite">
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
  detail: string
  severity: 'blocking' | 'warning'
  href?: string
  action?: string
}

function firstIssue(snapshot: StatusSnapshot): Issue | null {
  const { downloader, cookies } = snapshot

  if (!downloader.alive) {
    return {
      title: 'The downloader is not responding',
      detail: downloader.lastHeartbeat
        ? `Last seen ${formatRelativeInline(downloader.lastHeartbeat)}. Start it with "docker compose up -d gamdl-downloader". The activity log shows why it stopped.`
        : 'It has not reported in yet. It may still be starting. If this stays, start it with "docker compose up -d gamdl-downloader".',
      severity: 'blocking',
      href: '/activity',
      action: 'Open activity log',
    }
  }

  if (!cookies.exists) {
    return {
      title: 'Apple Music sign-in required',
      detail: 'Downloads cannot start until you upload a cookies.txt export from your browser.',
      severity: 'blocking',
      href: '/account',
      action: 'Upload cookies.txt',
    }
  }

  if (cookies.expired) {
    return {
      title: 'Your Apple Music cookies expired',
      detail: `They expired ${formatRelativeInline(cookies.soonestExpiry)}. Export a fresh cookies.txt to resume downloads.`,
      severity: 'blocking',
      href: '/account',
      action: 'Replace cookies.txt',
    }
  }

  if (typeof cookies.daysUntilExpiry === 'number' && cookies.daysUntilExpiry < 7) {
    return {
      title: 'Your Apple Music cookies expire soon',
      detail: `About ${formatCount(Math.max(0, cookies.daysUntilExpiry), 'day')} left. Replacing them now avoids a gap in syncing.`,
      severity: 'warning',
      href: '/account',
      action: 'Replace cookies.txt',
    }
  }

  return null
}
