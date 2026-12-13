'use client'

import * as React from 'react'
import { toast } from 'sonner'

import { Plus, Refresh } from '@/components/icons'
import { PageHeader } from '@/components/page-header'
import { PlaylistRow } from '@/components/playlist-row'
import { SetupNotice } from '@/components/setup-notice'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { describedBy, Field } from '@/components/ui/field'
import { Skeleton } from '@/components/ui/skeleton'
import { useStatus } from '@/hooks/use-status'
import { api, whileRetrying, actionError } from '@/lib/api'
import { focusContent, restoreLostFocus } from '@/lib/focus'
import { notifyError } from '@/lib/notify'
import { formatCount, formatEvery } from '@/lib/format'
import { waitingFor } from '@/lib/readiness'

export function LibraryPage() {
  const { data, error, loading, refresh, mutate } = useStatus()
  const [url, setUrl] = React.useState('')
  const [adding, setAdding] = React.useState(false)
  const [urlError, setUrlError] = React.useState<string | null>(null)
  const [checking, setChecking] = React.useState(false)
  // The playlist whose own check was asked for, until the downloader picks it up.
  const [checkingUrl, setCheckingUrl] = React.useState<string | null>(null)
  // Why a row's own action (check or remove) failed, shown on the row until the next attempt.
  const [rowErrors, setRowErrors] = React.useState<Record<string, string>>({})
  const clearRowError = (target: string) => setRowErrors(({ [target]: _cleared, ...rest }) => rest)

  const playlists = data?.playlists ?? []
  // What stands between a request and a download, if anything.
  const waiting = waitingFor(data)

  const addPlaylist = async () => {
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
      setUrl('')
      toast.success(result.name ? `Added “${result.name}”.` : 'Playlist added.', {
        // Only promise a download that can happen: the downloader has to be
        // running, signed in, and told about the new playlist.
        description: waiting
          ? `It will be downloaded once ${waiting}.`
          : result.syncRequested
            ? 'The download is starting now.'
            : 'It will be downloaded at the next scheduled check.',
      })
      await refresh()
    } catch (err) {
      // The reason goes under the field it is about, and the link stays typed.
      setUrlError(actionError(err, 'The playlist was not added.'))
    } finally {
      setAdding(false)
    }
  }

  const removePlaylist = async (target: string) => {
    clearRowError(target)
    // Optimistic: the row disappears immediately and comes back if the server
    // disagrees, so the UI never feels like it ignored the click.
    const index = data?.playlists.findIndex((p) => p.url === target) ?? -1
    const row = data?.playlists[index]
    mutate(
      (snapshot) => ({
        ...snapshot,
        playlists: snapshot.playlists.filter((p) => p.url !== target),
        summary: { ...snapshot.summary, total: Math.max(0, snapshot.summary.total - 1) },
        // Polls are not applied until the removal is answered, so the row does not come back meanwhile.
      }),
      true,
    )
    try {
      await api.removePlaylist(target)
      toast.success(row?.name ? `“${row.name}” removed.` : 'Playlist removed.')
      // The row and its button are gone, so focus moves to the page content.
      focusContent()
      await refresh()
    } catch (err) {
      // Only this row is put back, where it was. Restoring the whole earlier
      // list would undo what else has changed since.
      if (row)
        mutate((snapshot) =>
          snapshot.playlists.some((p) => p.url === target)
            ? snapshot
            : {
                ...snapshot,
                playlists: [
                  ...snapshot.playlists.slice(0, index),
                  row,
                  ...snapshot.playlists.slice(index),
                ],
                summary: { ...snapshot.summary, total: snapshot.summary.total + 1 },
              },
        )
      // The reason stays on the row, which is back in the list.
      setRowErrors((current) => ({
        ...current,
        [target]: actionError(err, 'The playlist was not removed.'),
      }))
    } finally {
      // Focus returns to the button that was used, once its row is back.
      requestAnimationFrame(() =>
        document
          .querySelector<HTMLElement>(`[data-playlist="${CSS.escape(target)}"] [data-remove]`)
          ?.focus(),
      )
    }
  }

  const checkOne = async (target: string) => {
    if (checkingUrl) return
    clearRowError(target)
    setCheckingUrl(target)
    try {
      await api.sync([target])
      const name = playlists.find((p) => p.url === target)?.name
      if (waiting) toast.message(`The check will start once ${waiting}.`)
      else toast.success(name ? `Checking “${name}” now.` : 'Checking that playlist now.')
      // The downloader takes a moment to start; the row then says Downloading.
      await new Promise((resolve) => setTimeout(resolve, 1500))
      await refresh()
    } catch (err) {
      // On the row, like every other failure of a row's own action.
      setRowErrors((current) => ({
        ...current,
        [target]: actionError(err, 'The check was not started.'),
      }))
    } finally {
      setCheckingUrl(null)
    }
  }

  const checkAll = async () => {
    setChecking(true)
    try {
      await api.sync()
      // Every playlist is being checked again, so an earlier failed check of one is out of date.
      setRowErrors({})
      if (waiting) toast.message(`The check will start once ${waiting}.`)
      else toast.success('Checking all playlists now.')
      await new Promise((resolve) => setTimeout(resolve, 1500))
      await refresh()
    } catch (err) {
      // The route's message already says the check was not started, and why.
      notifyError(actionError(err, 'The check was not started.'))
    } finally {
      setChecking(false)
    }
  }

  const failed = playlists.filter((p) => p.status === 'failed').length
  const tracks = playlists.reduce((sum, p) => sum + (p.availableCount ?? p.songCount ?? 0), 0)

  return (
    <div className="page page-wide">
      <PageHeader title="Library" />

      {/* Only shown when something actually needs doing. */}
      {data ? <SetupNotice snapshot={data} /> : null}

      <form
        onSubmit={(event) => {
          event.preventDefault()
          void addPlaylist()
        }}
      >
        <Field
          label="Add an Apple Music playlist"
          htmlFor="playlist-url"
          error={urlError}
          help="In Apple Music, open the playlist, choose Share, then Copy Link."
        >
          <div className="flex flex-col gap-2 sm:flex-row">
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
            <Button type="submit" size="field" pending={adding}>
              {adding ? null : <Plus />}
              Add playlist
            </Button>
          </div>
        </Field>
      </form>

      <section aria-labelledby="playlists-heading">
        <div className="section-bar">
          <div>
            <h2 id="playlists-heading" className="section-title">
              Playlists
            </h2>
            {data && playlists.length > 0 ? (
              <p className="section-note tnum mt-1">
                {formatCount(playlists.length, 'playlist')} · {formatCount(tracks, 'track')} on disk
                · checked {formatEvery(data.settings.frequency)}
                {failed > 0 ? (
                  <span className="text-foreground"> · {failed} failed, listed first</span>
                ) : null}
              </p>
            ) : null}
          </div>
          {playlists.length > 0 ? (
            <Button
              variant="secondary"
              onClick={checkAll}
              busy={Boolean(checkingUrl)}
              pending={checking}
            >
              {checking ? null : <Refresh />}
              Check all now
            </Button>
          ) : null}
        </div>

        {/* Announce list changes without stealing focus. */}
        <div aria-live="polite" className="sr-only">
          {loading ? 'Loading playlists' : error ? '' : formatCount(playlists.length, 'playlist')}
        </div>

        {/* The list stays, marked as possibly out of date, when a later refresh fails. */}
        {error && data ? (
          <p role="alert" className="row-error mb-3">
            This list is not updating. {whileRetrying(error)}
          </p>
        ) : null}

        {loading ? (
          <ul className="group-list" aria-hidden="true">
            {Array.from({ length: 3 }, (_, i) => (
              <li key={i} className="space-y-2 px-4 py-4">
                <Skeleton className="h-4 w-2/5" />
                <Skeleton className="h-3 w-3/5" />
              </li>
            ))}
          </ul>
        ) : error && !data ? (
          <div className="empty-state" role="alert">
            <p className="empty-title">The playlist list could not be loaded</p>
            <p>{error}</p>
            <Button variant="secondary" onClick={() => void refresh().then(restoreLostFocus)}>
              Try again
            </Button>
          </div>
        ) : playlists.length === 0 ? (
          <div className="empty-state">
            <p className="empty-title">No playlists yet</p>
            <p>
              Playlists you add appear here with their download progress. Each one is saved as audio
              files and an <code>.m3u8</code> playlist that your music server can read.
            </p>
          </div>
        ) : (
          <ul className="group-list">
            {/* A failed playlist needs attention, so it is not left below the fold. */}
            {[...playlists]
              .sort((a, b) => Number(b.status === 'failed') - Number(a.status === 'failed'))
              .map((playlist) => (
                <PlaylistRow
                  key={playlist.url}
                  playlist={playlist}
                  onRemove={(target) => void removePlaylist(target)}
                  onCheck={(target) => void checkOne(target)}
                  checking={checkingUrl === playlist.url}
                  checkBusy={Boolean(checkingUrl) || checking}
                  offline={!data?.downloader.alive}
                  signInNoticed={Boolean(
                    data?.downloader.alive && (!data.cookies.exists || data.cookies.expired),
                  )}
                  actionError={rowErrors[playlist.url]}
                />
              ))}
          </ul>
        )}
      </section>
    </div>
  )
}
