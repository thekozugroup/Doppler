'use client'

import * as React from 'react'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'

import { Artwork } from '@/components/artwork'
import { NavArrowLeft } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { refreshBridge, useBridge } from '@/hooks/use-bridge'
import { useStatus } from '@/hooks/use-status'
import { buildEntries, findEntry } from '@/lib/entries'
import { restoreLostFocus } from '@/lib/focus'
import { arrived, morphTo } from '@/lib/morph'
import { DownloadDetail } from './download-detail'
import { PairDetail, startComparison } from './pair-detail'

export function BackLink() {
  const router = useRouter()
  return (
    <Link
      href="/"
      className="back-link"
      onClick={(event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button) return
        // The cover shrinks back into the card it was opened from.
        if (morphTo('', () => router.push('/'))) event.preventDefault()
      }}
    >
      <NavArrowLeft className="size-4" />
      Playlists
    </Link>
  )
}

/** The top of a playlist's page: cover, name, facts, then its actions. */
export function PlaylistHead({
  name,
  artwork,
  children,
  actions,
}: {
  name: string
  artwork?: string
  /** The lines under the name. */
  children: React.ReactNode
  actions: React.ReactNode
}) {
  // The tab is named after the playlist, so two open playlists can be told apart.
  React.useEffect(() => {
    const before = document.title
    const mine = `${name} · Gamdl`
    document.title = mine
    // The framework can write the general title of this page again after this,
    // when the page is still arriving. Only that one is replaced.
    const keep = new MutationObserver(() => {
      if (document.title === 'Playlist · Gamdl') document.title = mine
    })
    keep.observe(document.head, { childList: true, subtree: true, characterData: true })
    return () => {
      keep.disconnect()
      // Left alone if the next page has already set its own.
      if (document.title === mine) document.title = before
    }
  }, [name])
  return (
    <header className="playlist-head">
      <Artwork src={artwork} className="size-24 rounded-md sm:size-32" morph="head" />
      <div className="playlist-head-text">
        <h1 className="page-title wrap-anywhere">{name}</h1>
        {children}
        <div className="playlist-actions">{actions}</div>
      </div>
    </header>
  )
}

export function PlaylistPage() {
  const params = useSearchParams()
  const asked = { pair: params.get('pair'), url: params.get('url') }
  const status = useStatus()
  const bridge = useBridge(true)
  // The track comparison of a synced playlist is asked for together with the
  // sync state, not after it. When the state is already here, the pair's own
  // part of the page is drawn at once and reads the comparison itself.
  const stateKnown = Boolean(bridge.snapshot)
  React.useEffect(() => {
    if (asked.pair && !stateKnown) startComparison(asked.pair)
    // Only when the page opens or the pair in the address changes.
  }, [asked.pair])
  const entries = React.useMemo(
    () =>
      buildEntries(
        status.data?.playlists ?? [],
        bridge.snapshot?.pairs ?? [],
        bridge.snapshot?.plans ?? [],
        bridge.snapshot?.checking,
      ),
    [status.data, bridge.snapshot],
  )
  const entry = findEntry(entries, asked)
  // A synced playlist is read from the sync state, a downloaded one from the downloader's.
  const failed = asked.pair
    ? bridge.snapshot
      ? ''
      : bridge.error
    : status.data
      ? ''
      : status.error
  const loading = asked.pair ? !bridge.snapshot && !bridge.error : status.loading
  // Lets a transition that opened this page run, once the head is in the document.
  React.useLayoutEffect(arrived, [Boolean(entry)])

  if (entry?.pair && bridge.snapshot)
    return <PairDetail entry={entry} pair={entry.pair} snapshot={bridge.snapshot} />
  if (entry?.playlist) return <DownloadDetail entry={entry} playlist={entry.playlist} />

  return (
    <div className="page page-wide">
      <BackLink />
      {loading ? (
        <div className="playlist-head" aria-busy="true" aria-label="Loading playlist">
          <Skeleton className="size-24 sm:size-32" />
          <div className="flex-1 space-y-3">
            <Skeleton className="h-7 w-3/5" />
            <Skeleton className="h-4 w-2/5" />
          </div>
        </div>
      ) : failed ? (
        <div className="empty-state" role="alert">
          <h1 className="empty-title">This playlist could not be loaded</h1>
          <p>{failed}</p>
          <Button
            variant="secondary"
            onClick={() =>
              void Promise.all([refreshBridge(), status.refresh()]).then(restoreLostFocus)
            }
          >
            Try again
          </Button>
        </div>
      ) : (
        <div className="empty-state">
          <h1 className="empty-title">This playlist is no longer here</h1>
          <p>It was removed, or the link is out of date.</p>
        </div>
      )}
    </div>
  )
}
