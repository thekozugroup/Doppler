'use client'

import * as React from 'react'
import {
  ArrowRight,
  ArrowUpRight,
  Check,
  CheckCheck,
  ChevronRight,
  AlertCircle as CircleAlert,
  Clock3,
  ListMusic,
  Music2,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Unplug,
  X,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  providerName,
  otherProvider,
  type BridgeState,
  type Pair,
  type Plan,
  type Playlist,
  type Provider,
} from '@/lib/bridge/types'

interface Snapshot extends BridgeState {
  connections: Record<Provider, boolean>
  youtubeConfigured: boolean
}
interface MusicKitInstance {
  authorize(): Promise<string>
}
declare global {
  interface Window {
    MusicKit?: {
      configure(config: {
        developerToken: string
        app: { name: string; build: string }
      }): Promise<MusicKitInstance>
    }
  }
}
async function loadMusicKit(): Promise<void> {
  if (window.MusicKit) return
  await new Promise<void>((resolve, reject) => {
    const script = document.createElement('script')
    script.src = 'https://js-cdn.music.apple.com/musickit/v3/musickit.js'
    script.onload = () => resolve()
    script.onerror = () => {
      script.remove()
      reject(
        new Error(
          'Apple Music sign-in could not load. Check network access and try again.',
        ),
      )
    }
    document.head.appendChild(script)
  })
}
async function getSnapshot(): Promise<Snapshot> {
  const response = await fetch('/api/bridge', { cache: 'no-store' })
  const body = await response.json()
  if (!response.ok)
    throw new Error(body.error || 'Could not load playlist sync.')
  return body
}
async function action(actionName: string, data: Record<string, unknown> = {}) {
  const response = await fetch('/api/bridge', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: actionName, ...data }),
  })
  const body = await response.json()
  if (!response.ok)
    throw new Error(body.error || 'The request failed. Try again.')
  return body
}
function ServiceIcon({
  provider,
  className = '',
}: {
  provider: Provider
  className?: string
}) {
  const Icon = provider === 'apple' ? Music2 : Play
  return (
    <span className={`service-icon ${className}`} aria-hidden="true">
      <Icon className="size-5" />
    </span>
  )
}
function relative(value?: string): string {
  if (!value) return 'Not checked yet'
  const minutes = Math.max(
    0,
    Math.floor((Date.now() - Date.parse(value)) / 60_000),
  )
  return minutes < 1
    ? 'Just now'
    : minutes < 60
      ? `${minutes}m ago`
      : `${Math.floor(minutes / 60)}h ago`
}
export function SyncPage() {
  const [snapshot, setSnapshot] = React.useState<Snapshot | null>(null)
  const [error, setError] = React.useState('')
  const [notice, setNotice] = React.useState('')
  const [busy, setBusy] = React.useState('')
  const [creating, setCreating] = React.useState(false)
  const [connecting, setConnecting] = React.useState<Provider | null>(null)
  const [reviewId, setReviewId] = React.useState<string | null>(null)
  const refresh = React.useCallback(async () => {
    try {
      setSnapshot(await getSnapshot())
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Could not load playlist sync.',
      )
    }
  }, [])
  React.useEffect(() => {
    void refresh()
    const query = new URLSearchParams(window.location.search)
    if (query.get('connected'))
      setNotice(
        'YouTube Music connected. Choose playlists to create your first pair.',
      )
    if (query.get('connectionError')) setError(query.get('connectionError')!)
    if (query.size) window.history.replaceState(null, '', '/sync')
    const timer = window.setInterval(() => {
      if (!document.hidden) void refresh()
    }, 15_000)
    return () => window.clearInterval(timer)
  }, [refresh])
  const run = async (key: string, fn: () => Promise<void>) => {
    setError('')
    setNotice('')
    setBusy(key)
    try {
      await fn()
      await refresh()
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'The operation failed. Try again.',
      )
    } finally {
      setBusy('')
    }
  }
  const plans = snapshot?.plans || []
  const review = plans.find((plan) => plan.pairId === reviewId)
  const reviewPair = snapshot?.pairs.find((pair) => pair.id === reviewId)
  const ready = Boolean(
    snapshot?.connections.apple && snapshot?.connections.youtube,
  )
  const pending = plans.filter(
    (plan) =>
      plan.state === 'pending' &&
      (plan.additions.length || plan.removals.length),
  ).length

  return (
    <div className="sync-workspace">
      <div className="sync-heading">
        <div>
          <h2 className="sync-title">Your music, in step.</h2>
          <p className="sync-intro">
            One source for every playlist. A little less keeping up.
          </p>
        </div>
        {Boolean(snapshot?.pairs.length) && (
          <Button
            onClick={() => setCreating(true)}
            disabled={!ready || Boolean(busy)}
            className="gap-2"
          >
            <Plus className="size-4" />
            New pair
          </Button>
        )}
      </div>
      {error && (
        <div role="alert" className="sync-message sync-error">
          <CircleAlert className="size-4 shrink-0" />
          <div>
            <p>{error}</p>
            <Button
              variant="link"
              className="h-auto p-0"
              onClick={() => {
                setError('')
                void refresh()
              }}
            >
              Reload status
            </Button>
          </div>
          <button
            aria-label="Dismiss error"
            onClick={() => setError('')}
            className="ml-auto p-1"
          >
            <X className="size-4" />
          </button>
        </div>
      )}
      {notice && (
        <div role="status" className="sync-message">
          <Check className="size-4 shrink-0" />
          <p>{notice}</p>
        </div>
      )}

      <section aria-label="Connected music services" className="service-strip">
        {!snapshot ? (
          <>
            <Skeleton className="h-20" />
            <Skeleton className="h-20" />
          </>
        ) : (
          (['apple', 'youtube'] as const).map((provider) => (
            <div key={provider} className="service-connection">
              <ServiceIcon provider={provider} />
              <div className="min-w-0 flex-1">
                <h3 className="font-semibold">{providerName(provider)}</h3>
                <p className="mt-1 flex items-center gap-1.5 text-footnote text-muted-foreground">
                  {snapshot.connections[provider] ? (
                    <>
                      <span className="size-1.5 rounded-full bg-primary" />
                      Connected
                    </>
                  ) : (
                    'Connect to access your playlists'
                  )}
                </p>
              </div>
              {snapshot.connections[provider] ? (
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={`Disconnect ${providerName(provider)}`}
                  disabled={Boolean(busy)}
                  onClick={() => setConnecting(provider)}
                >
                  <Unplug className="size-4" />
                </Button>
              ) : (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setConnecting(provider)}
                >
                  Connect
                  <ArrowUpRight className="ml-1.5 size-3.5" />
                </Button>
              )}
            </div>
          ))
        )}
      </section>

      <section aria-labelledby="pairs-title" className="pair-section">
        <div className="section-heading">
          <div className="flex flex-wrap items-center gap-3">
            <h3 id="pairs-title" className="text-title3">
              Playlist pairs
            </h3>
            {snapshot && (
              <span className="count-label">{snapshot.pairs.length}</span>
            )}
            {pending > 0 && (
              <span className="review-count">{pending} to review</span>
            )}
          </div>
          <span className="hidden items-center gap-1.5 text-footnote text-muted-foreground sm:flex">
            <Clock3 className="size-3.5" />
            Checks hourly · you approve changes
          </span>
        </div>
        {!snapshot ? (
          <div className="space-y-3">
            <Skeleton className="h-24" />
            <Skeleton className="h-24" />
          </div>
        ) : !snapshot.pairs.length ? (
          <div className="sync-empty">
            <div className="empty-route" aria-hidden="true">
              <ServiceIcon provider="apple" />
              <span className="route-line" />
              <ArrowRight className="size-4 text-primary" />
              <span className="route-line" />
              <ServiceIcon provider="youtube" />
            </div>
            <h4 className="mt-6 text-title2">
              A favourite playlist. Both places.
            </h4>
            <p className="mx-auto mt-3 max-w-[44ch] text-subhead leading-relaxed text-muted-foreground">
              Pair a playlist from each service, choose which one leads, and
              review what changes before anything moves.
            </p>
            <Button
              className="mt-6 gap-2"
              variant={ready ? 'default' : 'outline'}
              onClick={() =>
                ready
                  ? setCreating(true)
                  : setConnecting(
                      !snapshot.connections.apple ? 'apple' : 'youtube',
                    )
              }
            >
              {ready ? (
                <>
                  <Plus className="size-4" />
                  Create a pair
                </>
              ) : (
                <>
                  Connect{' '}
                  {snapshot.connections.apple ? 'YouTube Music' : 'Apple Music'}
                  <ArrowRight className="size-4" />
                </>
              )}
            </Button>
            <p className="mt-5 text-caption text-muted-foreground">
              Your source playlist stays untouched.
            </p>
          </div>
        ) : (
          <div className="pair-list">
            {snapshot.pairs.map((pair) => {
              const plan = plans.find((item) => item.pairId === pair.id)
              const changeCount =
                plan?.state === 'pending'
                  ? plan.additions.length + plan.removals.length
                  : 0
              return (
                <article key={pair.id} className="pair-row">
                  <div className="pair-art" aria-hidden="true">
                    <ListMusic className="size-6" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <h4 className="truncate font-semibold">{pair.name}</h4>
                    <p className="pair-route">
                      <span>{providerName(pair.source)}</span>
                      <ArrowRight className="size-3 shrink-0" />
                      <span>{providerName(otherProvider(pair.source))}</span>
                    </p>
                    <p className="mt-2 text-caption text-muted-foreground">
                      {pair.enabled ? 'Hourly check' : 'Checks paused'}
                      <span className="mx-2">·</span>
                      {relative(pair.checkedAt)}
                      <span className="mx-2">·</span>
                      {pair.mode === 'mirror'
                        ? 'Add & remove'
                        : 'Additions only'}
                    </p>
                    {pair.error && (
                      <p
                        className="mt-2 text-footnote text-destructive"
                        role="status"
                      >
                        {pair.error}
                      </p>
                    )}
                  </div>
                  <div className="pair-actions">
                    <div className="flex items-center gap-2">
                      {changeCount ? (
                        <Button size="sm" onClick={() => setReviewId(pair.id)}>
                          {changeCount} changes
                          <ChevronRight className="ml-1 size-4" />
                        </Button>
                      ) : (
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={Boolean(busy) || !ready}
                          onClick={() =>
                            void run(pair.id, async () => {
                              const plan = await action('preview', {
                                id: pair.id,
                              })
                              if (plan.additions.length || plan.removals.length)
                                setReviewId(pair.id)
                              else setNotice(`${pair.name} is up to date.`)
                            })
                          }
                        >
                          <RefreshCw
                            className={`mr-2 size-3.5 ${busy === pair.id ? 'animate-spin' : ''}`}
                          />
                          {busy === pair.id ? 'Checking…' : 'Check changes'}
                        </Button>
                      )}
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label={`${pair.enabled ? 'Pause' : 'Resume'} checks for ${pair.name}`}
                        disabled={Boolean(busy)}
                        onClick={() =>
                          void run(pair.id, async () => {
                            await action('toggle', { id: pair.id })
                          })
                        }
                      >
                        {pair.enabled ? (
                          <Pause className="size-3.5" />
                        ) : (
                          <Play className="size-3.5" />
                        )}
                      </Button>
                    </div>
                    <Button
                      variant="link"
                      className="h-auto p-0 text-caption text-muted-foreground"
                      onClick={() => setReviewId(`remove:${pair.id}`)}
                    >
                      Remove pair
                    </Button>
                  </div>
                </article>
              )
            })}
          </div>
        )}
      </section>

      <div className="sync-footnote">
        <CheckCheck className="size-4 shrink-0 text-primary" />
        <p>
          Every change gets a preview. Uncertain matches wait for your choice.
          Music files stay where they are.
        </p>
      </div>
      {snapshot?.events.length ? (
        <section className="mt-10" aria-labelledby="recent-title">
          <h3 id="recent-title" className="mb-4 text-title3">
            Recently synced
          </h3>
          <div className="divide-y">
            {snapshot.events.slice(0, 5).map((event) => (
              <div key={event.id} className="flex items-start gap-3 py-4">
                {event.status === 'success' ? (
                  <Check className="mt-0.5 size-4 text-primary" />
                ) : (
                  <CircleAlert className="mt-0.5 size-4 text-destructive" />
                )}
                <div className="min-w-0 flex-1">
                  <p className="font-medium">{event.name}</p>
                  <p className="mt-1 text-footnote text-muted-foreground">
                    {event.message}
                  </p>
                </div>
                <time
                  className="text-caption text-muted-foreground"
                  dateTime={event.at}
                >
                  {relative(event.at)}
                </time>
              </div>
            ))}
          </div>
        </section>
      ) : null}

      {creating && (
        <PairBuilder
          onClose={() => setCreating(false)}
          onCreated={() => {
            setCreating(false)
            setNotice(
              'Pair created. Check for changes to build your first preview.',
            )
            void refresh()
          }}
        />
      )}
      {connecting && (
        <ConnectionPanel
          provider={connecting}
          connected={Boolean(snapshot?.connections[connecting])}
          youtubeConfigured={Boolean(snapshot?.youtubeConfigured)}
          onClose={() => setConnecting(null)}
          onChanged={() => {
            setConnecting(null)
            void refresh()
          }}
        />
      )}
      <Dialog
        open={Boolean(reviewId?.startsWith('remove:'))}
        onOpenChange={(open) => {
          if (!open) setReviewId(null)
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Remove this pair?</DialogTitle>
            <DialogDescription>
              The playlists on both services stay as they are. Scheduled checks
              and the saved preview for this pair will be removed.
            </DialogDescription>
          </DialogHeader>
          <div className="mt-4 flex justify-end gap-2">
            <Button variant="outline" onClick={() => setReviewId(null)}>
              Keep pair
            </Button>
            <Button
              variant="destructive"
              disabled={Boolean(busy)}
              onClick={() =>
                void run('remove', async () => {
                  await action('remove', { id: reviewId?.slice(7) })
                  setReviewId(null)
                })
              }
            >
              Remove pair
            </Button>
          </div>
        </DialogContent>
      </Dialog>
      {review && reviewPair && (
        <ReviewPanel
          plan={review}
          pair={reviewPair}
          error={error}
          busy={Boolean(busy)}
          onClose={() => setReviewId(null)}
          onResolve={(sourceId, targetId) =>
            void run('resolve', async () => {
              await action('resolve', { id: review.id, sourceId, targetId })
            })
          }
          onApply={() =>
            void run('apply', async () => {
              await action('apply', { id: review.id })
              setReviewId(null)
              setNotice(
                `${reviewPair.name} synced. Your source playlist was not changed.`,
              )
            })
          }
          onRecheck={() =>
            void run('recheck', async () => {
              await action('preview', { id: reviewPair.id })
            })
          }
        />
      )}
    </div>
  )
}

function ConnectionPanel({
  provider,
  connected,
  youtubeConfigured,
  onClose,
  onChanged,
}: {
  provider: Provider
  connected: boolean
  youtubeConfigured: boolean
  onClose(): void
  onChanged(): void
}) {
  const [developerToken, setDeveloperToken] = React.useState('')
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState('')
  const connect = async () => {
    setBusy(true)
    setError('')
    try {
      if (provider === 'youtube') {
        const result = await action('connect-youtube')
        window.location.assign(result.url)
        return
      }
      await loadMusicKit()
      if (!window.MusicKit)
        throw new Error('Apple Music sign-in is unavailable. Try again.')
      const music = await window.MusicKit.configure({
        developerToken: developerToken.trim(),
        app: { name: 'Gamdl', build: '2.0' },
      })
      const userToken = await music.authorize()
      await action('connect-apple', {
        developerToken: developerToken.trim(),
        userToken,
      })
      setDeveloperToken('')
      onChanged()
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Could not connect. Try again.',
      )
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose()
      }}
    >
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <div className="mb-3">
            <ServiceIcon provider={provider} />
          </div>
          <DialogTitle>
            {connected
              ? `${providerName(provider)} is connected`
              : `Connect ${providerName(provider)}`}
          </DialogTitle>
          <DialogDescription>
            {connected
              ? 'Disconnecting pauses access to this service. Your playlists and saved pairs stay in place.'
              : provider === 'apple'
                ? 'Authorize your Apple Music library with MusicKit. Downloader cookies are separate from playlist permissions.'
                : 'Sign in with Google to read playlists and apply the changes you approve.'}
          </DialogDescription>
        </DialogHeader>
        {error && (
          <p role="alert" className="mt-3 text-subhead text-destructive">
            {error}
          </p>
        )}
        {connected ? (
          <Button
            variant="outline"
            disabled={busy}
            className="mt-4"
            onClick={async () => {
              setBusy(true)
              try {
                await action('disconnect', { provider })
                onChanged()
              } catch (err) {
                setError(
                  err instanceof Error ? err.message : 'Could not disconnect.',
                )
              } finally {
                setBusy(false)
              }
            }}
          >
            <Unplug className="mr-2 size-4" />
            Disconnect account
          </Button>
        ) : (
          <>
            {provider === 'apple' ? (
              <div className="my-4 space-y-2">
                <Label htmlFor="developer-token">
                  MusicKit developer token
                </Label>
                <Input
                  id="developer-token"
                  type="password"
                  value={developerToken}
                  onChange={(event) => setDeveloperToken(event.target.value)}
                  autoComplete="off"
                  aria-describedby="token-help"
                />
                <p
                  id="token-help"
                  className="text-footnote leading-relaxed text-muted-foreground"
                >
                  Create a signed developer token with your Apple Developer
                  MusicKit key. It is used only for music authorization and
                  stored privately on this server.
                </p>
                <a
                  href="https://developer.apple.com/documentation/applemusicapi/generating-developer-tokens"
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-footnote text-primary underline underline-offset-4"
                >
                  Apple’s token setup guide
                  <ArrowUpRight className="size-3" />
                </a>
              </div>
            ) : !youtubeConfigured ? (
              <div className="my-4 rounded-md bg-muted p-4 text-subhead leading-relaxed">
                <p className="font-medium">Google sign-in needs server setup</p>
                <p className="mt-2 text-muted-foreground">
                  Configure a Google OAuth web client with the YouTube Data API
                  enabled, then set its client ID, secret and this app’s base
                  URL. The steps are in{' '}
                  <code className="text-caption">
                    docs/CROSS_PLATFORM_SYNC.md
                  </code>
                  .
                </p>
              </div>
            ) : (
              <p className="my-4 text-subhead leading-relaxed text-muted-foreground">
                YouTube Music playlists use your YouTube account. Google will
                show the requested YouTube permissions before you continue.
              </p>
            )}
            <Button
              className="mt-2 w-full"
              disabled={
                busy ||
                (provider === 'apple'
                  ? !developerToken.trim()
                  : !youtubeConfigured)
              }
              onClick={() => void connect()}
            >
              {busy
                ? 'Connecting…'
                : `Continue with ${provider === 'apple' ? 'Apple Music' : 'Google'}`}
              <ArrowUpRight className="ml-2 size-4" />
            </Button>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}

function PairBuilder({
  onClose,
  onCreated,
}: {
  onClose(): void
  onCreated(): void
}) {
  const [source, setSource] = React.useState<Provider>('apple')
  const [playlists, setPlaylists] = React.useState<
    Record<Provider, Playlist[]>
  >({ apple: [], youtube: [] })
  const [sourceId, setSourceId] = React.useState('')
  const [destinationId, setDestinationId] = React.useState('')
  const [mode, setMode] = React.useState<'add' | 'mirror'>('mirror')
  const [loading, setLoading] = React.useState(true)
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState('')
  const load = React.useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      // The server serializes provider token refreshes, so load accounts in order.
      const result: Record<Provider, Playlist[]> = { apple: [], youtube: [] }
      for (const service of ['apple', 'youtube'] as const) {
        const response = await fetch(`/api/bridge?playlists=${service}`, {
          cache: 'no-store',
        })
        const data = await response.json()
        if (!response.ok)
          throw new Error(data.error || 'Could not load playlists.')
        result[service] = data
      }
      setPlaylists(result)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load playlists.')
    } finally {
      setLoading(false)
    }
  }, [])
  React.useEffect(() => {
    void load()
  }, [load])
  const destination = otherProvider(source)
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose()
      }}
    >
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Create a playlist pair</DialogTitle>
          <DialogDescription>
            Changes flow from the source to the destination. You review every
            addition and removal.
          </DialogDescription>
        </DialogHeader>
        <form
          className="mt-4 space-y-5"
          onSubmit={async (event) => {
            event.preventDefault()
            setBusy(true)
            setError('')
            try {
              await action('create', { source, sourceId, destinationId, mode })
              onCreated()
            } catch (err) {
              setError(
                err instanceof Error ? err.message : 'Could not create pair.',
              )
            } finally {
              setBusy(false)
            }
          }}
        >
          <fieldset>
            <legend className="mb-2 text-subhead font-medium">
              Which service leads?
            </legend>
            <div className="grid grid-cols-2 gap-2">
              {(['apple', 'youtube'] as const).map((service) => (
                <button
                  type="button"
                  key={service}
                  aria-pressed={source === service}
                  className={`source-choice ${source === service ? 'source-selected' : ''}`}
                  onClick={() => {
                    setSource(service)
                    setSourceId('')
                    setDestinationId('')
                  }}
                >
                  <ServiceIcon provider={service} />
                  <span>{providerName(service)}</span>
                  {source === service && (
                    <Check className="ml-auto size-4 text-primary" />
                  )}
                </button>
              ))}
            </div>
          </fieldset>
          {loading ? (
            <div className="space-y-4">
              <Skeleton className="h-16" />
              <Skeleton className="h-16" />
            </div>
          ) : (
            <>
              <div className="space-y-2">
                <Label htmlFor="source-playlist">
                  Source playlist · {providerName(source)}
                </Label>
                <Select value={sourceId} onValueChange={setSourceId}>
                  <SelectTrigger id="source-playlist">
                    <SelectValue placeholder="Choose the playlist to follow" />
                  </SelectTrigger>
                  <SelectContent>
                    {playlists[source].map((playlist) => (
                      <SelectItem key={playlist.id} value={playlist.id}>
                        {playlist.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {!playlists[source].length && (
                  <p className="text-footnote text-muted-foreground">
                    No playlists found. Create one in {providerName(source)},
                    then reload.
                  </p>
                )}
              </div>
              <div className="space-y-2">
                <Label htmlFor="destination-playlist">
                  Destination playlist · {providerName(destination)}
                </Label>
                <Select value={destinationId} onValueChange={setDestinationId}>
                  <SelectTrigger id="destination-playlist">
                    <SelectValue placeholder="Choose an editable playlist" />
                  </SelectTrigger>
                  <SelectContent>
                    {playlists[destination]
                      .filter((p) => p.editable)
                      .map((playlist) => (
                        <SelectItem key={playlist.id} value={playlist.id}>
                          {playlist.name}
                        </SelectItem>
                      ))}
                  </SelectContent>
                </Select>
                <p className="text-footnote text-muted-foreground">
                  Use an existing playlist you own. Its changes will be shown in
                  the preview.
                </p>
              </div>
            </>
          )}
          <fieldset className="space-y-2">
            <legend className="mb-2 text-subhead font-medium">
              What should stay in sync?
            </legend>
            <label className="flex cursor-pointer items-start gap-3 text-subhead">
              <input
                type="radio"
                name="sync-mode"
                checked={mode === 'mirror'}
                onChange={() => setMode('mirror')}
                className="mt-1 accent-[hsl(var(--primary))]"
              />
              <span>
                Additions and removals
                <span className="mt-1 block text-footnote text-muted-foreground">
                  Review tracks to add and tracks to remove.
                </span>
              </span>
            </label>
            <label className="flex cursor-pointer items-start gap-3 text-subhead">
              <input
                type="radio"
                name="sync-mode"
                checked={mode === 'add'}
                onChange={() => setMode('add')}
                className="mt-1 accent-[hsl(var(--primary))]"
              />
              <span>
                Additions only
                <span className="mt-1 block text-footnote text-muted-foreground">
                  Keep existing destination tracks.
                </span>
              </span>
            </label>
          </fieldset>
          {source === 'youtube' && mode === 'mirror' && (
            <p className="rounded-md bg-muted p-3 text-footnote leading-relaxed">
              Apple’s API supports additions. Removals will appear in the
              preview and need to be made in Apple Music before you can apply.
            </p>
          )}
          {error && (
            <div role="alert" className="text-subhead text-destructive">
              {error}
              <Button
                type="button"
                variant="link"
                className="ml-2 h-auto p-0"
                onClick={() => void load()}
              >
                Reload playlists
              </Button>
            </div>
          )}
          <div className="flex justify-end gap-2 border-t pt-4">
            <Button
              type="button"
              variant="outline"
              onClick={onClose}
              disabled={busy}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={loading || busy || !sourceId || !destinationId}
            >
              {busy ? 'Creating…' : 'Create pair'}
              <ArrowRight className="ml-2 size-4" />
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function ReviewPanel({
  plan,
  pair,
  error,
  busy,
  onClose,
  onResolve,
  onApply,
  onRecheck,
}: {
  plan: Plan
  pair: Pair
  error: string
  busy: boolean
  onClose(): void
  onResolve(sourceId: string, targetId: string): void
  onApply(): void
  onRecheck(): void
}) {
  const unresolved = plan.additions.filter((match) => !match.target).length
  const applicable =
    plan.state === 'pending' &&
    !plan.blocked &&
    !unresolved &&
    Boolean(plan.additions.length || plan.removals.length)
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose()
      }}
    >
      <DialogContent className="review-dialog sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Review changes</DialogTitle>
          <DialogDescription>
            {pair.sourceName} <span aria-hidden="true">→</span>{' '}
            {pair.destinationName}
            <span className="mt-1 block">
              Applying changes updates{' '}
              {providerName(otherProvider(pair.source))} only.
            </span>
          </DialogDescription>
        </DialogHeader>
        <div className="review-totals">
          <span>
            <strong>{plan.additions.length}</strong> to add
          </span>
          <span>
            <strong>{plan.removals.length}</strong> to remove
          </span>
          <span className="text-muted-foreground">
            {plan.unchanged} unchanged
          </span>
        </div>
        {plan.blocked && (
          <p role="status" className="sync-message text-footnote">
            <CircleAlert className="size-4 shrink-0" />
            {plan.blocked}
          </p>
        )}
        {plan.error && (
          <p role="alert" className="text-subhead text-destructive">
            {plan.error}
          </p>
        )}
        {error && error !== plan.error && (
          <p role="alert" className="text-subhead text-destructive">
            {error}
          </p>
        )}
        {unresolved > 0 && (
          <p className="text-footnote text-muted-foreground">
            {unresolved}{' '}
            {unresolved === 1 ? 'recording needs' : 'recordings need'} your
            choice. Different versions are never selected automatically.
          </p>
        )}
        <div className="review-tracks">
          {plan.additions.length > 0 && (
            <section aria-label="Tracks to add">
              <h3 className="review-section-title">
                <Plus className="size-4" />
                Add to {providerName(otherProvider(pair.source))}
              </h3>
              {plan.additions.map((match, index) => (
                <div
                  className="review-track"
                  key={`${match.source.id}-${index}`}
                >
                  <div className="track-glyph">
                    <Music2 className="size-4" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="break-words text-subhead font-medium">
                      {match.source.title}
                    </p>
                    <p className="mt-1 text-footnote text-muted-foreground">
                      {match.source.artist || 'Unknown artist'}
                    </p>
                    {match.target ? (
                      <p className="mt-2 flex items-center gap-1 text-caption text-primary">
                        <Check className="size-3" />
                        {match.target.title} · {match.target.artist}
                      </p>
                    ) : match.candidates.length ? (
                      <div className="mt-3">
                        <Label className="sr-only" htmlFor={`match-${index}`}>
                          Recording for {match.source.title}
                        </Label>
                        <Select
                          onValueChange={(target) =>
                            onResolve(match.source.id, target)
                          }
                          disabled={busy}
                        >
                          <SelectTrigger id={`match-${index}`}>
                            <SelectValue placeholder="Choose the correct recording" />
                          </SelectTrigger>
                          <SelectContent>
                            {match.candidates.map((candidate) => (
                              <SelectItem
                                key={candidate.id}
                                value={candidate.id}
                              >
                                {candidate.title} · {candidate.artist}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                    ) : (
                      <p className="mt-2 text-caption text-destructive">
                        No recording found. Resolve this track on the source
                        service, then check again.
                      </p>
                    )}
                  </div>
                </div>
              ))}
            </section>
          )}
          {plan.removals.length > 0 && (
            <section aria-label="Tracks to remove">
              <h3 className="review-section-title">
                <X className="size-4" />
                Remove from {providerName(otherProvider(pair.source))}
              </h3>
              {plan.removals.map((track, index) => (
                <div className="review-track" key={`${track.id}-${index}`}>
                  <div className="track-glyph">
                    <Music2 className="size-4" />
                  </div>
                  <div>
                    <p className="text-subhead font-medium">{track.title}</p>
                    <p className="mt-1 text-footnote text-muted-foreground">
                      {track.artist}
                    </p>
                  </div>
                </div>
              ))}
            </section>
          )}
          {!plan.additions.length && !plan.removals.length && (
            <p className="py-6 text-center text-subhead text-muted-foreground">
              These playlists are up to date.
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-4">
          <Button variant="ghost" disabled={busy} onClick={onRecheck}>
            <RefreshCw className="mr-2 size-4" />
            Check again
          </Button>
          <div className="flex gap-2">
            <Button variant="outline" disabled={busy} onClick={onClose}>
              Close
            </Button>
            <Button disabled={busy || !applicable} onClick={onApply}>
              {busy
                ? 'Working…'
                : `Apply ${plan.additions.length + plan.removals.length} changes`}
              <ArrowRight className="ml-2 size-4" />
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
