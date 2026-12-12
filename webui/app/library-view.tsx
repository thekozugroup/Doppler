'use client'

import * as React from 'react'
import { toast } from 'sonner'

import { Plus, Refresh, Spinner } from '@/components/icons'
import { PageHeader } from '@/components/page-header'
import { PlaylistRow } from '@/components/playlist-row'
import { SetupChecklist } from '@/components/setup-checklist'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { useStatus } from '@/hooks/use-status'
import { api, ApiError } from '@/lib/api'
import { formatCount, formatEvery } from '@/lib/format'

export function LibraryPage() {
  const { data, error, loading, refresh, mutate } = useStatus()
  const [url, setUrl] = React.useState('')
  const [adding, setAdding] = React.useState(false)
  const [urlError, setUrlError] = React.useState<string | null>(null)
  const [removing, setRemoving] = React.useState<string | null>(null)
  const [syncing, setSyncing] = React.useState(false)

  const playlists = data?.playlists ?? []

  const addPlaylist = async () => {
    const trimmed = url.trim()
    if (adding) return
    if (!trimmed) {
      setUrlError('Paste an Apple Music playlist link first.')
      return
    }
    setUrlError(null)
    setAdding(true)
    try {
      const result = await api.addPlaylist(trimmed)
      setUrl('')
      toast.success(result.name ? `Added “${result.name}”` : 'Playlist added', {
        // The route reports whether it managed to wake the downloader. Claiming
        // a sync started when it did not is how someone ends up waiting an hour
        // wondering why nothing happened.
        description: result.syncRequested
          ? 'The download is starting now.'
          : 'It will be downloaded at the next scheduled check.',
      })
      await refresh()
    } catch (err) {
      // The reason goes under the field it is about, and the link stays typed.
      setUrlError(
        err instanceof ApiError
          ? err.message
          : 'That link could not be added. Check that it is an Apple Music playlist link.',
      )
    } finally {
      setAdding(false)
    }
  }

  const removePlaylist = async (target: string) => {
    setRemoving(target)
    // Optimistic: the row disappears immediately and comes back if the server
    // disagrees, so the UI never feels like it ignored the click.
    const previous = data
    mutate((snapshot) => ({
      ...snapshot,
      playlists: snapshot.playlists.filter((p) => p.url !== target),
      summary: { ...snapshot.summary, total: Math.max(0, snapshot.summary.total - 1) },
    }))
    try {
      await api.removePlaylist(target)
      toast.success('Playlist removed')
      await refresh()
    } catch (err) {
      if (previous) mutate(() => previous)
      toast.error('The playlist was not removed', {
        description: err instanceof ApiError ? err.message : undefined,
      })
    } finally {
      setRemoving(null)
    }
  }

  const syncOne = async (target: string) => {
    try {
      await api.sync([target])
      const name = playlists.find((p) => p.url === target)?.name
      toast.success(name ? `Checking “${name}” now` : 'Checking that playlist now')
      setTimeout(() => void refresh(), 1500)
    } catch (err) {
      toast.error('The check was not started', {
        description: err instanceof ApiError ? err.message : undefined,
      })
    }
  }

  const syncAll = async () => {
    setSyncing(true)
    try {
      await api.sync()
      toast.success('Checking all playlists now')
      setTimeout(() => void refresh(), 1500)
    } catch (err) {
      toast.error('The check was not started', {
        description: err instanceof ApiError ? err.message : undefined,
      })
    } finally {
      setSyncing(false)
    }
  }

  const tracks = playlists.reduce((sum, p) => sum + (p.availableCount ?? p.songCount ?? 0), 0)

  return (
    <div className="page page-wide">
      <PageHeader title="Library" />

      {/* Only shown when something actually needs doing. */}
      {data ? <SetupChecklist snapshot={data} /> : null}

      <form
        onSubmit={(event) => {
          event.preventDefault()
          void addPlaylist()
        }}
      >
        <Label htmlFor="playlist-url" className="mb-2 block">
          Add an Apple Music playlist
        </Label>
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
            aria-describedby={urlError ? 'playlist-url-error' : 'playlist-url-help'}
            className="min-w-0 sm:flex-1"
          />
          <Button type="submit" size="field" disabled={adding}>
            {adding ? <Spinner /> : <Plus />}
            Add playlist
          </Button>
        </div>
        {urlError ? (
          <p id="playlist-url-error" role="alert" className="form-error mt-2">
            {urlError}
          </p>
        ) : null}
        <p id="playlist-url-help" className="form-help mt-2">
          In Apple Music, open the playlist, choose Share, then Copy Link. The first download
          starts as soon as you add it.
        </p>
      </form>

      <section aria-labelledby="playlists-heading">
        <div className="section-bar">
          <div>
            <h2 id="playlists-heading" className="section-title">
              Playlists
            </h2>
            {data && playlists.length > 0 ? (
              <p className="section-note tnum mt-1">
                {formatCount(playlists.length, 'playlist')} · {formatCount(tracks, 'track')} on
                disk · checked {formatEvery(data.settings.frequency)}
              </p>
            ) : null}
          </div>
          {playlists.length > 0 ? (
            <Button variant="secondary" onClick={syncAll} disabled={syncing}>
              {syncing ? <Spinner /> : <Refresh />}
              Check all now
            </Button>
          ) : null}
        </div>

        {/* Announce list changes without stealing focus. */}
        <div aria-live="polite" className="sr-only">
          {loading ? 'Loading playlists' : formatCount(playlists.length, 'playlist')}
        </div>

        {loading ? (
          <ul className="group-list" aria-hidden="true">
            {Array.from({ length: 3 }, (_, i) => (
              <li key={i} className="space-y-2 px-4 py-4">
                <Skeleton className="h-4 w-2/5" />
                <Skeleton className="h-3 w-3/5" />
              </li>
            ))}
          </ul>
        ) : error ? (
          <div className="empty-state" role="alert">
            <p className="empty-title">The playlist list could not be loaded</p>
            <p>{error}</p>
            <Button variant="secondary" onClick={() => void refresh()}>
              Try again
            </Button>
          </div>
        ) : playlists.length === 0 ? (
          <div className="empty-state">
            <p className="empty-title">No playlists yet</p>
            <p>
              Playlists you add appear here with their download progress. Each one is saved as
              audio files and an <code>.m3u8</code> playlist that your music server can read.
            </p>
          </div>
        ) : (
          <ul className="group-list">
            {playlists.map((playlist) => (
              <PlaylistRow
                key={playlist.url}
                playlist={playlist}
                onRemove={(target) => void removePlaylist(target)}
                onSync={(target) => void syncOne(target)}
                busy={removing === playlist.url}
              />
            ))}
          </ul>
        )}
      </section>
    </div>
  )
}
