'use client'

import * as React from 'react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'

import { DataTransferBoth, Plus, Refresh } from '@/components/icons'
import { PageHeader } from '@/components/page-header'
import { PlaylistCard } from '@/components/playlist-card'
import { RowError } from '@/components/row-error'
import { SetupNotice } from '@/components/setup-notice'
import { PairForm } from '@/components/sync/pair-form'
import { ServicesLink } from '@/components/sync/services-link'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { describedBy, Field } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { refreshBridge, useBridge } from '@/hooks/use-bridge'
import { useStatus } from '@/hooks/use-status'
import { actionError, api, whileRetrying } from '@/lib/api'
import { attentionCount, buildEntries, entryStatus } from '@/lib/entries'
import { restoreLostFocus } from '@/lib/focus'
import { formatCount, formatEvery } from '@/lib/format'
import { arrived } from '@/lib/morph'
import { notifyError } from '@/lib/notify'
import { downloadsNeeded, waitingFor } from '@/lib/readiness'

/** The two ways to add a playlist: download one from a link, or sync two that exist. */
function AddDialog({
  canSync,
  waiting,
  onClose,
  onSync,
  onAdded,
}: {
  /** Both services are connected, so two playlists can be chosen. */
  canSync: boolean
  /** What stands between a request and a download, if anything. */
  waiting: string | null
  onClose(): void
  onSync(): void
  onAdded(syncRequested: boolean): void
}) {
  const [url, setUrl] = React.useState('')
  const [adding, setAdding] = React.useState(false)
  const [urlError, setUrlError] = React.useState<string | null>(null)

  const add = async () => {
    const trimmed = url.trim()
    if (adding) return
    if (!trimmed) {
      setUrlError('Paste an Apple Music playlist link first.')
      document.getElementById('playlist-url')?.focus()
      return
    }
    setUrlError(null)
    setAdding(true)
    try {
      const result = await api.addPlaylist(trimmed)
      toast.success(result.name ? `Added “${result.name}”.` : 'Playlist added.', {
        // Only promise a download that can happen: the downloader has to be
        // running, signed in, and told about the new playlist.
        description: waiting
          ? `It will be downloaded once ${waiting}.`
          : result.syncRequested
            ? 'The download is starting now.'
            : 'It will be downloaded at the next scheduled check.',
      })
      onAdded(result.syncRequested)
    } catch (err) {
      // The reason goes under the field it is about, and the link stays typed.
      setUrlError(actionError(err, 'The playlist was not added.'))
      setAdding(false)
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !adding) onClose()
      }}
    >
      <DialogContent
        busy={adding}
        className="sm:max-w-lg"
        // With a mouse the link can be pasted at once. On a touch screen focus
        // stays on the dialog, so the keyboard does not open over it.
        openFocus={() => document.getElementById('playlist-url')}
      >
        <DialogHeader>
          <DialogTitle>Add a playlist</DialogTitle>
          <DialogDescription>
            Download a playlist from Apple Music, or sync two playlists between Apple Music and
            YouTube Music.
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          <form
            onSubmit={(event) => {
              event.preventDefault()
              void add()
            }}
          >
            <Field
              label="Apple Music playlist link"
              htmlFor="playlist-url"
              error={urlError}
              help="In Apple Music, open the playlist, choose Share, then Copy Link."
            >
              {/* On a phone the button comes last, so the error and the help sit under the field they are about. */}
              <div className="contents sm:flex sm:gap-2">
                <Input
                  id="playlist-url"
                  value={url}
                  onChange={(event) => {
                    setUrl(event.target.value)
                    if (urlError) setUrlError(null)
                  }}
                  placeholder="https://music.apple.com/…"
                  inputMode="url"
                  autoComplete="off"
                  spellCheck={false}
                  aria-invalid={urlError ? true : undefined}
                  aria-describedby={describedBy('playlist-url', {
                    help: true,
                    error: Boolean(urlError),
                  })}
                  className="min-w-0 sm:flex-1"
                />
                <Button type="submit" size="field" pending={adding} className="max-sm:order-1">
                  {adding ? 'Adding…' : 'Download'}
                </Button>
              </div>
            </Field>
          </form>
          <div className="add-sync">
            <div className="min-w-0 flex-1">
              <p className="text-subhead">Sync two playlists</p>
              <p className="form-help mt-0.5">
                {canSync
                  ? 'Choose a playlist on each service. They are checked every hour.'
                  : 'Connect Apple Music and YouTube Music first.'}
              </p>
              {canSync ? null : <ServicesLink className="mt-2" />}
            </div>
            {canSync ? (
              <Button variant="secondary" busy={adding} onClick={onSync}>
                <DataTransferBoth />
                Choose playlists
              </Button>
            ) : null}
          </div>
        </DialogBody>
      </DialogContent>
    </Dialog>
  )
}

export function PlaylistsPage() {
  const router = useRouter()
  const { data, error, loading, refresh, watchClosely } = useStatus()
  const bridge = useBridge(true)
  const [panel, setPanel] = React.useState<'add' | 'sync' | null>(null)
  const [checking, setChecking] = React.useState(false)

  const snapshot = bridge.snapshot
  const offline = data ? !data.downloader.alive : false
  const waiting = waitingFor(data)
  const canSync = Boolean(snapshot?.connections.apple && snapshot.connections.youtube)
  const entries = React.useMemo(() => {
    const all = buildEntries(
      data?.playlists ?? [],
      snapshot?.pairs ?? [],
      snapshot?.plans ?? [],
      snapshot?.checking,
    )
    // What is waiting for the person is not left below the fold.
    return [...all].sort(
      (a, b) => Number(entryStatus(b).attention) - Number(entryStatus(a).attention),
    )
  }, [data, snapshot])
  const attention = attentionCount(entries)
  const downloads = data?.playlists.length ?? 0
  // Each list comes from its own request. The page waits for the first answer of both.
  const pending = (loading && !error) || (!snapshot && !bridge.error)

  const checkAll = async () => {
    setChecking(true)
    try {
      await api.sync()
      if (waiting) toast.message(`The check will start once ${waiting}.`)
      else toast.success('Checking all downloads now.')
      await new Promise((resolve) => setTimeout(resolve, 1500))
      await refresh()
    } catch (err) {
      // The route's message already says the check was not started, and why.
      notifyError(actionError(err, 'The check was not started.'))
    } finally {
      setChecking(false)
    }
  }

  // Settings links here to choose the playlists of a first sync.
  React.useEffect(() => {
    if (!snapshot || !new URLSearchParams(window.location.search).has('sync')) return
    window.history.replaceState(null, '', '/')
    setPanel(canSync ? 'sync' : 'add')
  }, [snapshot, canSync])

  // Lets a transition back to this page run, once the cards are in the document.
  React.useLayoutEffect(arrived, [entries.length > 0])

  const failed = [error, bridge.error].filter((reason): reason is string => Boolean(reason))

  return (
    <div className="page page-wide">
      <PageHeader
        title="Playlists"
        lede={
          entries.length > 0 && data && !pending ? (
            <span className="tnum max-sm:block max-sm:min-h-[2lh]">
              {formatCount(entries.length, 'playlist')}
              {attention > 0
                ? ` · ${attention} ${attention === 1 ? 'needs' : 'need'} attention, listed first`
                : ''}
              {downloads > 0 ? ` · downloads checked ${formatEvery(data.settings.frequency)}` : ''}
            </span>
          ) : data && !pending && !entries.length ? undefined : (
            // Holds the line before the first answer, so the text does not push the page down
            // when it arrives. On a phone the text can take two lines, so two are held there,
            // before and after: the buttons under it then stay where they are.
            <span aria-hidden="true" className="max-sm:block max-sm:min-h-[2lh]">
              {'\u00a0'}
            </span>
          )
        }
      >
        <div className="header-actions flex flex-wrap gap-2">
          {/* In place before the first answer, and inactive until then, so the header does not
              change size when the answer arrives. Removed only when nothing is downloaded. */}
          {!data || downloads > 0 ? (
            <Button variant="secondary" onClick={checkAll} pending={checking} busy={!data}>
              {checking ? null : <Refresh />}
              {checking ? 'Checking…' : 'Check downloads now'}
            </Button>
          ) : null}
          <Button onClick={() => setPanel('add')}>
            <Plus />
            Add playlist
          </Button>
        </div>
      </PageHeader>

      {/* Only shown when something actually needs doing. */}
      {/* Held until the list is ready, so the two arrive together: a notice put
          above a placeholder that is already drawn would push it down. */}
      {data && !pending ? (
        <SetupNotice
          snapshot={data}
          needed={downloadsNeeded(data.playlists.length, bridge) ?? false}
        />
      ) : null}

      {/* Outside the list below, which is drawn anew when it arrives: this node stays, so the change is announced. */}
      {/* Announce list changes without stealing focus. */}
      <div aria-live="polite" className="sr-only">
        {pending
          ? 'Loading playlists'
          : failed.length > 0 && !entries.length
            ? // The alert below says the list could not be loaded; a count would be wrong.
              ''
            : formatCount(entries.length, 'playlist')}
      </div>
      <section key={pending ? 'placeholder' : 'list'} aria-label="Playlists">
        {/* The list stays, marked as possibly out of date, when a later read fails. */}
        {failed.length > 0 && entries.length > 0 ? (
          <RowError role="alert" className="mb-3">
            This list is not updating. {whileRetrying(failed[0])}
          </RowError>
        ) : null}

        {/* The placeholder is drawn from the start, so the area is not blank, and it stays
            until the status and the sync answer (or their errors) are both in: only then is it
            known whether a notice goes above the list, and downloads drawn first would be pushed
            down by the synced playlists listed above them. */}
        {pending ? (
          <ul key="placeholder" className="card-list" aria-hidden="true">
            {Array.from({ length: 3 }, (_, i) => (
              <li key={i}>
                <Skeleton className="h-20 sm:h-[5.5rem]" />
              </li>
            ))}
          </ul>
        ) : failed.length > 0 && !entries.length ? (
          <div className="empty-state" role="alert">
            <p className="empty-title">Your playlists could not be loaded</p>
            <p>{failed[0]}</p>
            <Button
              variant="secondary"
              onClick={() => void Promise.all([refresh(), refreshBridge()]).then(restoreLostFocus)}
            >
              Try again
            </Button>
          </div>
        ) : entries.length === 0 ? (
          <div className="empty-state">
            <p className="empty-title">No playlists yet</p>
            <p>
              Select Add playlist to download an Apple Music playlist as audio files and an{' '}
              <code>.m3u8</code> file your music server can read, or to sync two playlists between
              Apple Music and YouTube Music.
            </p>
          </div>
        ) : (
          <ul className="card-list">
            {entries.map((entry) => (
              <PlaylistCard key={entry.key} entry={entry} offline={offline} />
            ))}
          </ul>
        )}
      </section>

      {panel === 'add' ? (
        <AddDialog
          canSync={canSync}
          waiting={waiting}
          onClose={() => setPanel(null)}
          onSync={() => setPanel('sync')}
          onAdded={(syncRequested) => {
            setPanel(null)
            void refresh().then(() => {
              // The downloader takes a moment to start; the card should say so as soon as it has.
              if (syncRequested) watchClosely()
            })
          }}
        />
      ) : null}
      {panel === 'sync' && snapshot ? (
        <PairForm
          verifierOn={snapshot.ai.enabled}
          held={false}
          onClose={() => setPanel(null)}
          onSaved={(_text, createdId) => {
            setPanel(null)
            void refreshBridge().then(() => {
              // A new sync shows nothing useful until it has been checked once,
              // so its page is opened and the first check starts there.
              if (createdId) router.push(`/playlist?pair=${encodeURIComponent(createdId)}&new=1`)
            })
          }}
        />
      ) : null}
    </div>
  )
}
