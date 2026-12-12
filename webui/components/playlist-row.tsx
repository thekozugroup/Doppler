'use client'

import Link from 'next/link'

import { Refresh, Trash } from '@/components/icons'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import type { Playlist } from '@/lib/api'
import { formatCount, formatRelative } from '@/lib/format'
import { cn } from '@/lib/utils'

/* Status is a dot and a word. The dot's colour repeats the word; it never replaces it. */
const STATUS = {
  running: { label: 'Downloading', tone: 'status-busy' },
  complete: { label: 'Up to date', tone: 'status-ok' },
  partial: { label: 'Some tracks missing', tone: 'status-warn' },
  failed: { label: 'Last download failed', tone: 'status-bad' },
  idle: { label: 'Waiting for first download', tone: '' },
} as const

/** A download the downloader was running when it stopped answering. */
const INTERRUPTED = { label: 'Download interrupted', tone: 'status-warn' } as const

export function PlaylistRow({
  playlist,
  onRemove,
  onCheck,
  removing,
  checking,
  checkBusy,
  offline,
  signInNoticed,
  removeError,
}: {
  playlist: Playlist
  onRemove: (url: string) => void
  onCheck: (url: string) => void
  /** The row is being removed. */
  removing?: boolean
  /** A check of this playlist was asked for and has not started yet. */
  checking?: boolean
  /** Another playlist's check is being asked for, so this one has to wait. */
  checkBusy?: boolean
  /** The downloader is not answering, so nothing is being downloaded. */
  offline?: boolean
  /** The page already says the sign-in needs replacing, with a button to do it. */
  signInNoticed?: boolean
  /** Why the last attempt to remove this playlist failed. */
  removeError?: string
}) {
  const downloading = playlist.status === 'running' && !offline
  const status =
    playlist.status === 'running' && offline
      ? INTERRUPTED
      : (STATUS[playlist.status] ?? STATUS.idle)
  const progress = playlist.progress
  const showProgress = downloading && progress && progress.total > 0
  const percent = showProgress ? Math.min(100, (progress.current / progress.total) * 100) : 0
  const missing = playlist.missingCount ?? 0
  const aboutSignIn = playlist.lastError
    ? /cookie|sign-in|signed in/i.test(playlist.lastError)
    : false

  return (
    <li
      data-playlist={playlist.url}
      className={cn(
        'flex flex-wrap items-center gap-x-2 py-3.5 pr-2 pl-4',
        removing && 'pointer-events-none opacity-50',
      )}
    >
      <div className="min-w-0 flex-1">
        <p className="text-callout font-medium wrap-anywhere">{playlist.name}</p>

        <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-footnote text-muted-foreground">
          <span className={cn('status', status.tone)}>{status.label}</span>
          {showProgress ? (
            <span className="tnum">
              {progress.current} of {progress.total}
            </span>
          ) : (
            <>
              {playlist.songCount ? (
                <span className="tnum">{formatCount(playlist.songCount, 'track')}</span>
              ) : null}
              {missing > 0 ? (
                <span className="tnum">{missing} not available from Apple</span>
              ) : null}
              {playlist.lastDownloaded ? (
                <span>Checked {formatRelative(playlist.lastDownloaded)}</span>
              ) : null}
            </>
          )}
        </p>
      </div>

      {/* Nothing to start while a download is running; the status line says so. */}
      {downloading ? (
        <span className="size-9 pointer-coarse:size-11" aria-hidden="true" />
      ) : (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              busy={checkBusy}
              pending={checking}
              onClick={() => onCheck(playlist.url)}
              aria-label={`Check this playlist now: ${playlist.name}`}
            >
              {checking ? null : <Refresh />}
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top">Check this playlist now</TooltipContent>
        </Tooltip>
      )}

      {/* Removal asks first and names the playlist. */}
      <Dialog>
        <Tooltip>
          <TooltipTrigger asChild>
            <DialogTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                data-remove
                aria-label={`Remove playlist: ${playlist.name}`}
              >
                <Trash />
              </Button>
            </DialogTrigger>
          </TooltipTrigger>
          <TooltipContent side="top">Remove playlist</TooltipContent>
        </Tooltip>

        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Remove “{playlist.name}”?</DialogTitle>
            <DialogDescription>
              It is no longer checked or downloaded, and leaves this list. Music already downloaded
              stays on disk. The playlist file moves to the <code>.trash</code> folder next to it.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="secondary">Cancel</Button>
            </DialogClose>
            <DialogClose asChild>
              <Button variant="destructive" onClick={() => onRemove(playlist.url)}>
                Remove playlist
              </Button>
            </DialogClose>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Below the name and the buttons, at the full width of the row. */}
      {showProgress ? (
        <div
          className="mt-2 h-1 max-w-sm basis-full overflow-hidden rounded-full bg-muted"
          role="progressbar"
          aria-valuenow={progress.current}
          aria-valuemin={0}
          aria-valuemax={progress.total}
          aria-label={`${playlist.name} download progress`}
        >
          <div
            className="h-full rounded-full bg-brand transition-[width] duration-200 ease-standard"
            style={{ width: `${percent}%` }}
          />
        </div>
      ) : playlist.lastError ? (
        <p
          className={cn(
            'row-error basis-full pr-2',
            playlist.status !== 'failed' && 'text-warning',
          )}
        >
          {playlist.lastError}{' '}
          {/* The fix is one click from the reason, unless the page already offers it. */}
          {aboutSignIn ? (
            signInNoticed ? null : (
              <Link href="/account" className="text-link text-foreground">
                Replace cookies.txt
              </Link>
            )
          ) : /\bSettings\b/.test(playlist.lastError) ? (
            <Link href="/settings" className="text-link text-foreground">
              Open Settings
            </Link>
          ) : (
            <Link
              href={`/activity?filter=${encodeURIComponent(playlist.name)}`}
              className="text-link text-foreground"
            >
              Show its log lines
            </Link>
          )}
        </p>
      ) : null}
      {removeError ? (
        <p role="alert" className="row-error basis-full pr-2">
          {removeError}
        </p>
      ) : null}
    </li>
  )
}
