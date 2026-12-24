'use client'

import * as React from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'

import { Artwork } from '@/components/artwork'
import { ArrowRight, NavArrowRight } from '@/components/icons'
import { otherProvider, providerName } from '@/lib/bridge/types'
import { entryStatus, type Entry } from '@/lib/entries'
import { formatCount } from '@/lib/format'
import { morphTo } from '@/lib/morph'
import { cn } from '@/lib/utils'
import { useNow } from './use-now'

/*
 * One playlist on the Playlists page: its cover, its name, where it lives,
 * and one status. The whole card opens the playlist.
 */
export function PlaylistCard({ entry, offline }: { entry: Entry; offline: boolean }) {
  const { pair, playlist } = entry
  // Changes that pass 30 minutes while the page is open stop reading as ready to apply.
  const status = entryStatus(entry, offline, useNow())
  const count = pair?.trackCount ?? playlist?.songCount
  const progress = playlist?.status === 'running' && !offline ? playlist.progress : null
  const router = useRouter()
  return (
    <li>
      <Link
        href={entry.href}
        className="playlist-card"
        onClick={(event) => {
          // A click that opens a new tab or window is left to the browser.
          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button)
            return
          if (morphTo(entry.href, () => router.push(entry.href))) event.preventDefault()
        }}
      >
        <Artwork src={entry.artwork} className="size-14 sm:size-16" morph={entry.href} />
        <span className="min-w-0">
          <span className="card-title">{entry.name}</span>
          <span className="card-facts">
            {pair ? (
              <span className="inline-flex flex-wrap items-center gap-x-1.5" translate="no">
                {providerName(pair.source)}
                <span className="inline-flex items-center gap-x-1.5 whitespace-nowrap">
                  <ArrowRight className="size-3" aria-label="to" />
                  {providerName(otherProvider(pair.source))}
                </span>
              </span>
            ) : (
              <span translate="no">Apple Music</span>
            )}
            {count ? <span className="tnum">{formatCount(count, 'track')}</span> : null}
            {playlist?.status === 'complete' || playlist?.status === 'partial' ? (
              <span>Downloaded</span>
            ) : null}
          </span>
          {progress && progress.total > 0 ? (
            <span
              className="mt-2 block h-1 max-w-xs overflow-hidden rounded-full bg-secondary"
              role="progressbar"
              aria-valuenow={progress.current}
              aria-valuemin={0}
              aria-valuemax={progress.total}
              aria-label={`${entry.name} download progress`}
            >
              <span
                className="block h-full rounded-full bg-brand transition-[width] duration-200 ease-standard"
                style={{ width: `${Math.min(100, (progress.current / progress.total) * 100)}%` }}
              />
            </span>
          ) : null}
        </span>
        <span className={cn('status card-status', status.tone)}>
          {/* A line breaks between the parts first: "5 to decide · 2 waiting to apply" or "2 ready to apply" is not cut inside one. Any wording works: only " · " is looked for. */}
          <span>
            {[status.label, status.also?.label]
              .filter(Boolean)
              .join(' · ')
              .split(' · ')
              .map((part, index, parts) => (
                <React.Fragment key={index}>
                  <span className="inline-block">
                    {part}
                    {index < parts.length - 1 ? ' ·' : ''}
                  </span>
                  {index < parts.length - 1 ? ' ' : ''}
                </React.Fragment>
              ))}
          </span>
        </span>
        <NavArrowRight className="card-arrow" />
      </Link>
    </li>
  )
}
