'use client'

import Link from 'next/link'

import { WarningCircle } from '@/components/icons'
import { Button } from '@/components/ui/button'
import type { StatusSnapshot } from '@/lib/api'
import { formatRelativeInline } from '@/lib/format'

export function SetupNotice({ snapshot, needed }: { snapshot: StatusSnapshot; needed: boolean }) {
  // Someone who only syncs has no use for the downloader or its sign-in.
  const issue = needed ? firstIssue(snapshot) : null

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
  return (
    <div className="notice">
      <div className="notice-body">
        <WarningCircle />
        <div className="min-w-0">
          <p className="notice-title">{issue.title}</p>
          <p className="notice-detail">{issue.detail}</p>
        </div>
      </div>
      {issue.href ? (
        <Button asChild variant="secondary" className="self-start sm:self-center">
          {issue.href === '/account' ? (
            <a href="/account" target="_blank" rel="noopener noreferrer">
              {issue.action}
              <span className="sr-only"> (opens a new window)</span>
            </a>
          ) : (
            <Link href={issue.href}>{issue.action}</Link>
          )}
        </Button>
      ) : null}
    </div>
  )
}

interface Issue {
  title: string
  detail: React.ReactNode
  href?: string
  action?: string
}

function firstIssue(snapshot: StatusSnapshot): Issue | null {
  const { downloader, downloadAccount } = snapshot

  if (!downloader.alive) {
    const compose = snapshot.trial ? './scripts/trial.sh' : 'docker compose'
    return {
      title: 'The downloader is not responding',
      detail: downloader.lastHeartbeat ? (
        <>
          Last seen {formatRelativeInline(downloader.lastHeartbeat)}. Start it with{' '}
          <code>{compose} up -d gamdl-downloader</code>. Activity shows why it stopped.
        </>
      ) : (
        <>
          It has not reported in yet. It may still be starting. If this stays, start it with{' '}
          <code>{compose} up -d gamdl-downloader</code>.
        </>
      ),
      href: '/activity',
      action: 'Open Activity',
    }
  }

  if (downloadAccount === 'signed-in') return null
  if (downloadAccount === 'unavailable') {
    return {
      title: 'Apple Music sign-in unavailable',
      detail: 'Check the owner and permissions of the config folder on the Docker host.',
      href: '/account',
      action: 'View details',
    }
  }
  return {
    title:
      downloadAccount === 'expired'
        ? 'Apple Music sign-in expired'
        : 'Apple Music sign-in required',
    detail:
      'Sign in again to start downloads. Your existing music and playlist files stay in place.',
    href: '/account',
    action: 'Sign in',
  }
}
