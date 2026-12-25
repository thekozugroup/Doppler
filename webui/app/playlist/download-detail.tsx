'use client'

import * as React from 'react'

import { Reason } from '@/components/reason'
import { useTryAgain } from '@/components/use-try-again'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'

import { DataTransferBoth, MoreHoriz, Refresh } from '@/components/icons'
import { RowError } from '@/components/row-error'
import { PairForm } from '@/components/sync/pair-form'
import { TrackList, type TrackItem } from '@/components/track-list'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Skeleton } from '@/components/ui/skeleton'
import { refreshBridge, useBridge } from '@/hooks/use-bridge'
import { useStatus } from '@/hooks/use-status'
import { actionError, api, errorMessage, request, type Playlist } from '@/lib/api'
import { idleLabel, type Entry } from '@/lib/entries'
import { formatCount, formatRelativeInline, withoutNames } from '@/lib/format'
import { notifySuccess } from '@/lib/notify'
import { waitingFor } from '@/lib/readiness'
import type { FileTrack } from '@/lib/store'
import { cn } from '@/lib/utils'
import { BackLink, PlaylistHead } from './playlist-view'

/* Status is a dot and a word. The dot's colour repeats the word; it never replaces it. */
const STATUS = {
  running: { label: 'Downloading', tone: 'status-busy' },
  complete: { label: 'Downloaded, up to date', tone: 'status-ok' },
  // Tracks Apple does not offer. Nothing to do about them here, so no warning colour.
  partial: { label: 'Downloaded, some tracks missing', tone: '' },
  failed: { label: 'Last download failed', tone: 'status-bad' },
} as const

/** Tracks that failed here, for the reason that is given below it. They are tried again. */
const TRACKS_FAILED = { label: 'Downloaded, some tracks failed', tone: 'status-warn' } as const

/** A download the downloader was running when it stopped answering. */
const INTERRUPTED = { label: 'Download interrupted', tone: '' } as const

/** Asking the downloader to check one playlist now. */
function useCheck(playlist: Playlist) {
  const { data, refresh } = useStatus()
  const [checking, setChecking] = React.useState(false)
  const [error, setError] = React.useState('')
  const check = async () => {
    if (checking) return
    setError('')
    setChecking(true)
    try {
      await api.sync([playlist.url])
      const waiting = waitingFor(data)
      if (waiting) toast.message(waiting)
      else notifySuccess('Checking the download now.')
      // The downloader takes a moment to start; the status then says Downloading.
      await new Promise((resolve) => setTimeout(resolve, 1500))
      await refresh()
    } catch (err) {
      setError(actionError(err, 'The check was not started.'))
    } finally {
      setChecking(false)
    }
  }
  return { check, checking, error }
}

/** The state of a playlist's download: status, counts, progress, and why it failed. */
function DownloadState({ playlist }: { playlist: Playlist }) {
  const { data } = useStatus()
  const offline = data ? !data.downloader.alive : false
  const downloading = playlist.status === 'running' && !offline
  const status =
    playlist.status === 'running' && offline
      ? INTERRUPTED
      : playlist.status === 'idle'
        ? { label: idleLabel(playlist), tone: '' }
        : playlist.status === 'partial' && playlist.lastError
          ? TRACKS_FAILED
          : STATUS[playlist.status]
  const progress = playlist.progress
  const showProgress = downloading && progress && progress.total > 0
  const missing = playlist.missingCount ?? 0
  const aboutSignIn = playlist.lastError
    ? /cookie|sign-in|signed in/i.test(withoutNames(playlist.lastError))
    : false
  const facts = showProgress
    ? [`${progress.current} of ${progress.total}`]
    : downloading && progress?.current
      ? [`Track ${progress.current}`]
      : [
          playlist.songCount ? formatCount(playlist.songCount, 'track') : '',
          missing > 0 ? `${missing} not available from Apple` : '',
          playlist.lastDownloaded ? `checked ${formatRelativeInline(playlist.lastDownloaded)}` : '',
        ].filter(Boolean)
  return (
    <>
      <p className={cn('status flex w-fit', status.tone)}>{status.label}</p>
      {facts.length > 0 ? <p className="pair-facts tnum">{facts.join(' · ')}</p> : null}
      {showProgress ? (
        <div
          className="mt-3 h-1 max-w-sm overflow-hidden rounded-full bg-muted"
          role="progressbar"
          aria-valuenow={progress.current}
          aria-valuemin={0}
          aria-valuemax={progress.total}
          aria-label="Download progress"
        >
          <div
            className="h-full rounded-full bg-brand transition-[width] duration-200 ease-standard"
            style={{ width: `${Math.min(100, (progress.current / progress.total) * 100)}%` }}
          />
        </div>
      ) : playlist.lastError ? (
        <>
          <RowError warn={playlist.status !== 'failed'}>{playlist.lastError}</RowError>
          {/* The fix is one click from the reason, on its own line as on a sync's page. */}
          <p className="mt-2 text-footnote">
            {aboutSignIn ? (
              <a href="/account" className="text-link" target="_blank" rel="noopener noreferrer">
                Sign in again<span className="sr-only"> (opens a new window)</span>
              </a>
            ) : /\bSettings\b/.test(withoutNames(playlist.lastError)) ? (
              <Link href="/settings" className="text-link">
                Open Settings
              </Link>
            ) : (
              <Link
                href={`/activity?filter=${encodeURIComponent(playlist.name)}`}
                className="text-link"
              >
                Show it in Activity
              </Link>
            )}
          </p>
        </>
      ) : null}
    </>
  )
}

function CheckButton({ playlist, label }: { playlist: Playlist; label: string }) {
  const { data } = useStatus()
  const { check, checking, error } = useCheck(playlist)
  // Nothing to start while a download is running; the status line says so.
  if (playlist.status === 'running' && data?.downloader.alive) return null
  return (
    <>
      <Button variant="secondary" pending={checking} onClick={() => void check()}>
        {checking ? null : <Refresh />}
        {checking ? 'Checking…' : label}
      </Button>
      {error ? (
        <RowError role="alert" className="basis-full">
          {error}
        </RowError>
      ) : null}
    </>
  )
}

/** The download of a synced playlist, as one section of its page. */
export function DownloadSection({ playlist }: { playlist: Playlist }) {
  return (
    <section aria-labelledby="download-title">
      <h2 id="download-title" className="section-title">
        Download
      </h2>
      <DownloadState playlist={playlist} />
      <div className="playlist-actions">
        <CheckButton playlist={playlist} label="Check download now" />
      </div>
    </section>
  )
}

/** The tracks in the playlist file the downloader wrote. */
function FileTracks({ playlist }: { playlist: Playlist }) {
  const [tracks, setTracks] = React.useState<FileTrack[] | null | undefined>(undefined)
  const [error, setError] = React.useState('')
  const [loading, setLoading] = React.useState(true)
  const load = React.useCallback(async () => {
    setLoading(true)
    try {
      const result = await request<{ tracks: FileTrack[] | null }>(
        `/api/playlists/tracks?url=${encodeURIComponent(playlist.url)}`,
      )
      setTracks(result.tracks)
      setError('')
    } catch (err) {
      setError(errorMessage(err, 'The tracks could not be loaded. Try again.'))
    } finally {
      setLoading(false)
    }
  }, [playlist.url])
  const again = useTryAgain(load, loading, error)
  // The file is rewritten by each download that finishes.
  React.useEffect(() => {
    void load()
  }, [load, playlist.lastDownloaded])
  const items: TrackItem[] = (tracks || []).map((track, index) => ({
    key: String(index),
    position: index + 1,
    title: track.title,
    meta: track.artist,
  }))
  return (
    <section aria-labelledby="tracks-title">
      <h2 id="tracks-title" tabIndex={-1} className="section-title">
        Tracks
      </h2>
      {error ? (
        <div role="alert" className="mb-4 space-y-3">
          <p className="form-error">
            {tracks ? (
              'The track list could not be updated. It may be out of date.'
            ) : (
              <Reason>{error}</Reason>
            )}
          </p>
          <Button variant="secondary" size="sm" pending={loading} onClick={again}>
            {loading ? 'Loading…' : 'Try again'}
          </Button>
        </div>
      ) : null}
      {error && !tracks ? null : tracks === undefined ? (
        <div className="space-y-2" aria-busy="true" aria-label="Loading tracks">
          <Skeleton className="h-14" />
          <Skeleton className="h-14" />
        </div>
      ) : !items.length ? (
        <div className="empty-state">
          <p>The tracks are listed here once the first download has finished.</p>
        </div>
      ) : (
        <TrackList items={items} covers={false} />
      )}
    </section>
  )
}

/** A playlist that is downloaded and not synced with YouTube Music. */
export function DownloadDetail({ entry, playlist }: { entry: Entry; playlist: Playlist }) {
  const router = useRouter()
  const { refresh } = useStatus()
  const { snapshot } = useBridge()
  const [panel, setPanel] = React.useState<'remove' | 'sync' | null>(null)
  const [removing, setRemoving] = React.useState(false)
  const [removeError, setRemoveError] = React.useState('')
  const canSync = Boolean(snapshot?.connections.apple && snapshot.connections.youtube)

  const remove = async () => {
    setRemoveError('')
    setRemoving(true)
    try {
      await api.removePlaylist(playlist.url)
      notifySuccess(`“${playlist.name}” removed.`)
      router.push('/')
      void refresh()
    } catch (err) {
      setRemoveError(actionError(err, 'The playlist was not removed.'))
      setRemoving(false)
    }
  }

  return (
    <div className="page page-wide">
      <BackLink />
      <PlaylistHead
        name={playlist.name}
        artwork={entry.artwork}
        actions={
          <>
            <CheckButton playlist={playlist} label="Check download now" />
            {canSync ? (
              <Button variant="secondary" onClick={() => setPanel('sync')}>
                <DataTransferBoth />
                Sync with YouTube Music
              </Button>
            ) : null}
            <DropdownMenu modal={false}>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon" aria-label="More actions">
                  <MoreHoriz />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start">
                <DropdownMenuItem className="text-destructive" onSelect={() => setPanel('remove')}>
                  Remove playlist
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </>
        }
      >
        <p className="pair-route">
          <span translate="no">Apple Music</span>
        </p>
        <div className="mt-2">
          <DownloadState playlist={playlist} />
        </div>
      </PlaylistHead>

      <FileTracks playlist={playlist} />

      {panel === 'sync' && snapshot ? (
        <PairForm
          verifierOn={snapshot.ai.enabled}
          held={false}
          onClose={() => setPanel(null)}
          onSaved={(_text, createdId) => {
            setPanel(null)
            void refreshBridge().then(() => {
              if (createdId) router.push(`/playlist?pair=${encodeURIComponent(createdId)}&new=1`)
            })
          }}
        />
      ) : null}
      {panel === 'remove' ? (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open && !removing) setPanel(null)
          }}
        >
          <DialogContent busy={removing} className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle>Remove “{playlist.name}”?</DialogTitle>
              <DialogDescription>
                It is no longer checked or downloaded, and leaves the list. Music already downloaded
                stays on disk. The playlist file moves to the <code>.trash</code> folder next to it.
              </DialogDescription>
            </DialogHeader>
            {removeError ? (
              <p role="alert" className="form-error">
                <Reason>{removeError}</Reason>
              </p>
            ) : null}
            <DialogFooter>
              <Button variant="secondary" busy={removing} onClick={() => setPanel(null)}>
                Cancel
              </Button>
              <Button variant="destructive" pending={removing} onClick={() => void remove()}>
                {removing ? 'Removing…' : 'Remove playlist'}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : null}
    </div>
  )
}
