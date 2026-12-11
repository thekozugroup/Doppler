'use client'

import * as React from 'react'
import {
  AlertCircle,
  ArrowRight,
  Check,
  Loader2,
  MoreHorizontal,
  Plus,
  RefreshCw,
  X,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  otherProvider,
  providerName,
  type Pair,
  type Plan,
  type Provider,
} from '@/lib/bridge/types'
import {
  action,
  changeCount,
  count,
  getJson,
  message,
  problemCount,
  relative,
  type Snapshot,
} from './api'
import { ComparePanel } from './compare-panel'
import { ConnectionPanel } from './connection-panel'
import { PairForm } from './pair-form'
import { ReviewPanel } from './review-panel'
import { VerifierPanel } from './verifier-panel'

type Panel =
  | { kind: 'connect'; provider: Provider }
  | { kind: 'verifier' }
  | { kind: 'create' }
  | { kind: 'options' | 'review' | 'compare' | 'remove'; pairId: string }

const autoLabel = (pair: Pair) =>
  pair.auto === 'all'
    ? 'Adds and removes automatically'
    : pair.auto === 'additions'
      ? 'Adds verified tracks automatically'
      : 'Changes wait for review'

function PairRow({
  pair,
  plan,
  ready,
  busy,
  onCheck,
  onOpen,
  onToggle,
}: {
  pair: Pair
  plan?: Plan
  ready: boolean
  busy: string
  onCheck(): void
  onOpen(kind: 'options' | 'review' | 'compare' | 'remove'): void
  onToggle(): void
}) {
  const changes = changeCount(plan)
  const problems = problemCount(plan)
  const checking = busy === pair.id
  const facts = [
    pair.mode === 'mirror' ? 'Additions and removals' : 'Additions only',
    autoLabel(pair),
    pair.eraCheck === false ? 'Original-release check off' : null,
    pair.downloadUrl ? 'Downloaded to Library' : null,
  ].filter(Boolean)
  return (
    <li className="pair-row">
      <div className="min-w-0 flex-1">
        <h3 className="truncate text-headline">{pair.name}</h3>
        <p className="pair-route">
          <span translate="no">{providerName(pair.source)}</span>
          <ArrowRight className="size-3.5 shrink-0" aria-label="leads" />
          <span translate="no">{providerName(otherProvider(pair.source))}</span>
          {pair.sourceName !== pair.destinationName && (
            <span className="truncate">· {pair.destinationName}</span>
          )}
        </p>
        <p className="pair-facts">{facts.join(' · ')}</p>
        <p className="pair-facts tnum">
          {pair.enabled ? `Checked ${relative(pair.checkedAt)}` : 'Hourly checks paused'}
          {pair.syncedAt && ` · Last applied ${relative(pair.syncedAt)}`}
          {plan?.state === 'pending' && plan.outOfOrder ? ` · ${count(plan.outOfOrder, 'track')} out of order` : ''}
        </p>
        {pair.error && (
          <p className="form-error mt-2" role="status">
            {pair.error}
          </p>
        )}
      </div>
      <div className="pair-actions">
        {changes || problems ? (
          <Button
            size="sm"
            variant={changes ? 'default' : 'outline'}
            disabled={Boolean(busy)}
            onClick={() => onOpen('review')}
          >
            {changes ? `Review ${count(changes, 'change')}` : `Review ${count(problems, 'problem')}`}
          </Button>
        ) : (
          <Button size="sm" variant="outline" disabled={Boolean(busy) || !ready} onClick={onCheck}>
            <RefreshCw className={checking ? 'animate-spin' : ''} aria-hidden="true" />
            {checking ? 'Checking…' : 'Check now'}
          </Button>
        )}
        {changes > 0 && problems > 0 && (
          <span className="pair-problems">
            <AlertCircle className="size-3.5" aria-hidden="true" />
            {count(problems, 'problem')}
          </span>
        )}
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon" aria-label={`More actions for ${pair.name}`}>
              <MoreHorizontal aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {(changes > 0 || problems > 0) && (
              <DropdownMenuItem disabled={Boolean(busy) || !ready} onSelect={onCheck}>
                Check now
              </DropdownMenuItem>
            )}
            <DropdownMenuItem onSelect={() => onOpen('compare')}>Compare playlists</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => onOpen('options')}>Options</DropdownMenuItem>
            <DropdownMenuItem disabled={Boolean(busy)} onSelect={onToggle}>
              {pair.enabled ? 'Pause hourly checks' : 'Resume hourly checks'}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem className="text-destructive focus:text-destructive" onSelect={() => onOpen('remove')}>
              Remove pair
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </li>
  )
}

export function SyncPage() {
  const [snapshot, setSnapshot] = React.useState<Snapshot | null>(null)
  const [error, setError] = React.useState('')
  const [notice, setNotice] = React.useState('')
  const [busy, setBusy] = React.useState('')
  const [panel, setPanel] = React.useState<Panel | null>(null)
  const refresh = React.useCallback(async () => {
    try {
      setSnapshot(await getJson<Snapshot>())
    } catch (err) {
      setError(message(err, 'Could not load playlist sync. Reload the page.'))
    }
  }, [])
  React.useEffect(() => {
    void refresh()
    const query = new URLSearchParams(window.location.search)
    if (query.get('connected')) setNotice('YouTube Music is connected.')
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
    } catch (err) {
      setError(message(err, 'The operation failed. Try again.'))
    } finally {
      await refresh()
      setBusy('')
    }
  }
  const close = () => setPanel(null)
  const saved = (text: string) => {
    close()
    setNotice(text)
    void refresh()
  }
  const pairs = snapshot?.pairs || []
  const plans = snapshot?.plans || []
  const planFor = (id: string) => plans.find((plan) => plan.pairId === id)
  const ready = Boolean(snapshot?.connections.apple && snapshot?.connections.youtube)
  const active = panel && 'pairId' in panel ? pairs.find((pair) => pair.id === panel.pairId) : undefined
  const activePlan = active ? planFor(active.id) : undefined
  const check = (pair: Pair, open = true) =>
    run(pair.id, async () => {
      const plan = await action<Plan>('preview', { id: pair.id })
      const problems = plan.issues?.length || 0
      if (plan.additions.length + plan.removals.length + problems) {
        if (open) setPanel({ kind: 'review', pairId: pair.id })
      } else setNotice(`${pair.name} is in sync. Nothing to add, remove or fix.`)
    })
  const waiting = pairs.filter((pair) => changeCount(planFor(pair.id)) > 0).length

  return (
    <div className="sync-page">
      <div aria-live="polite" className="empty:hidden">
        {error && (
          <div role="alert" className="banner banner-error">
            <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <p className="flex-1">{error}</p>
            <button type="button" aria-label="Dismiss message" onClick={() => setError('')} className="banner-close">
              <X className="size-4" aria-hidden="true" />
            </button>
          </div>
        )}
        {notice && (
          <div role="status" className="banner">
            <Check className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <p className="flex-1">{notice}</p>
            <button type="button" aria-label="Dismiss message" onClick={() => setNotice('')} className="banner-close">
              <X className="size-4" aria-hidden="true" />
            </button>
          </div>
        )}
      </div>

      <section aria-labelledby="connections-title">
        <h2 id="connections-title" className="section-title">
          Connections
        </h2>
        {!snapshot ? (
          <Skeleton className="h-[4.5rem] rounded-lg" />
        ) : (
          <ul className="connection-list">
            {(['apple', 'youtube'] as const).map((provider) => {
              const connected = snapshot.connections[provider]
              return (
                <li key={provider} className="connection">
                  <div className="min-w-0 flex-1">
                    <p className="font-medium" translate="no">
                      {providerName(provider)}
                    </p>
                    <p className={`connection-state ${connected ? 'connection-on' : ''}`}>
                      {connected && <Check className="size-3.5" aria-hidden="true" />}
                      {connected ? 'Connected' : 'Not connected'}
                    </p>
                  </div>
                  <Button
                    variant={connected ? 'ghost' : 'outline'}
                    size="sm"
                    disabled={Boolean(busy)}
                    onClick={() => setPanel({ kind: 'connect', provider })}
                  >
                    {connected ? 'Manage' : 'Connect'}
                  </Button>
                </li>
              )
            })}
            <li className="connection">
              <div className="min-w-0 flex-1">
                <p className="font-medium">Verifier model</p>
                <p className={`connection-state ${snapshot.ai.enabled ? 'connection-on' : ''}`}>
                  {snapshot.ai.enabled && <Check className="size-3.5 shrink-0" aria-hidden="true" />}
                  <span className="truncate" translate="no">
                    {snapshot.ai.enabled
                      ? snapshot.ai.model
                      : snapshot.ai.baseUrl
                        ? 'Off. Rules only'
                        : 'Not set up. Rules only'}
                  </span>
                </p>
              </div>
              <Button
                variant={snapshot.ai.baseUrl ? 'ghost' : 'outline'}
                size="sm"
                onClick={() => setPanel({ kind: 'verifier' })}
              >
                {snapshot.ai.baseUrl ? 'Manage' : 'Set up'}
              </Button>
            </li>
          </ul>
        )}
      </section>

      <section aria-labelledby="pairs-title">
        <div className="section-bar">
          <h2 id="pairs-title" className="section-title mb-0">
            Playlist pairs
            {snapshot && pairs.length > 0 && <span className="tab-count">{pairs.length}</span>}
          </h2>
          {waiting > 0 && <p className="track-meta">{count(waiting, 'pair')} waiting for review</p>}
          {pairs.length > 0 && (
            <Button className="ml-auto" size="sm" disabled={!ready || Boolean(busy)} onClick={() => setPanel({ kind: 'create' })}>
              <Plus aria-hidden="true" />
              New pair
            </Button>
          )}
        </div>
        {!snapshot ? (
          <div className="space-y-px" aria-busy="true" aria-label="Loading pairs">
            <Skeleton className="h-28 rounded-lg" />
          </div>
        ) : !pairs.length ? (
          <div className="empty-state">
            <h3 className="text-title3">No pairs yet</h3>
            <p>
              {ready
                ? 'Link a playlist on one service to a playlist on the other. Each hour Gamdl compares them, checks that every track is the original release, and shows you what would change.'
                : 'Connect Apple Music and YouTube Music first. Then link a playlist on one service to a playlist on the other.'}
            </p>
            <Button
              onClick={() =>
                setPanel(
                  ready
                    ? { kind: 'create' }
                    : { kind: 'connect', provider: snapshot.connections.apple ? 'youtube' : 'apple' },
                )
              }
            >
              {ready ? (
                <>
                  <Plus aria-hidden="true" />
                  New pair
                </>
              ) : (
                <span>
                  Connect{' '}
                  <span translate="no">{snapshot.connections.apple ? 'YouTube Music' : 'Apple Music'}</span>
                </span>
              )}
            </Button>
          </div>
        ) : (
          <ul className="pair-list">
            {pairs.map((pair) => (
              <PairRow
                key={pair.id}
                pair={pair}
                plan={planFor(pair.id)}
                ready={ready}
                busy={busy}
                onCheck={() => void check(pair)}
                onOpen={(kind) => setPanel({ kind, pairId: pair.id })}
                onToggle={() => void run('toggle', async () => void (await action('toggle', { id: pair.id })))}
              />
            ))}
          </ul>
        )}
      </section>

      {snapshot && snapshot.events.length > 0 && (
        <section aria-labelledby="recent-title">
          <h2 id="recent-title" className="section-title">
            Recent activity
          </h2>
          <ul className="event-list">
            {snapshot.events.slice(0, 8).map((event) => (
              <li key={event.id}>
                {event.status === 'success' ? (
                  <Check className="mt-0.5 size-4 shrink-0 text-success" aria-label="Succeeded" />
                ) : (
                  <AlertCircle className="mt-0.5 size-4 shrink-0 text-destructive" aria-label="Failed" />
                )}
                <p className="min-w-0 flex-1">
                  <span className="font-medium">{event.name}</span>
                  <span className="text-muted-foreground"> · {event.message}</span>
                </p>
                <time className="track-meta tnum shrink-0" dateTime={event.at}>
                  {relative(event.at)}
                </time>
              </li>
            ))}
          </ul>
        </section>
      )}

      {panel?.kind === 'create' && (
        <PairForm verifierOn={Boolean(snapshot?.ai.enabled)} onClose={close} onSaved={saved} />
      )}
      {panel?.kind === 'options' && active && (
        <PairForm pair={active} verifierOn={Boolean(snapshot?.ai.enabled)} onClose={close} onSaved={saved} />
      )}
      {panel?.kind === 'connect' && snapshot && (
        <ConnectionPanel
          provider={panel.provider}
          connected={snapshot.connections[panel.provider]}
          youtubeConfigured={snapshot.youtubeConfigured}
          onClose={close}
          onChanged={() => {
            close()
            void refresh()
          }}
        />
      )}
      {panel?.kind === 'verifier' && snapshot && (
        <VerifierPanel
          status={snapshot.ai}
          presets={snapshot.presets}
          onClose={close}
          onSaved={() => saved('Verifier model saved. It is used from the next check.')}
        />
      )}
      {panel?.kind === 'compare' && active && <ComparePanel pair={active} onClose={close} />}
      {panel?.kind === 'remove' && active && (
        <Dialog open onOpenChange={(open) => !open && !busy && close()}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Remove {active.name}?</DialogTitle>
              <DialogDescription>
                Hourly checks stop and the saved preview and match history for this pair are
                deleted. The playlists on both services, and anything already downloaded, are
                not changed.
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button variant="outline" disabled={Boolean(busy)} onClick={close}>
                Keep pair
              </Button>
              <Button
                variant="destructive"
                disabled={Boolean(busy)}
                onClick={() =>
                  void run('remove', async () => {
                    await action('remove', { id: active.id })
                    close()
                    setNotice(`${active.name} removed.`)
                  })
                }
              >
                {busy === 'remove' && <Loader2 className="animate-spin" aria-hidden="true" />}
                Remove pair
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
      {panel?.kind === 'review' && active && activePlan && (
        <ReviewPanel
          plan={activePlan}
          pair={active}
          error={error}
          busy={busy}
          handlers={{
            onClose: close,
            onRecheck: () => void run('recheck', async () => void (await action('preview', { id: active.id }))),
            onApply: () =>
              void run('apply', async () => {
                const result = await action<{ added: number; removed: number }>('apply', { id: activePlan.id })
                close()
                setNotice(
                  `${active.name}: added ${count(result.added, 'track')}, removed ${count(result.removed, 'track')}.${active.downloadUrl ? ' The downloader has been told.' : ''}`,
                )
              }),
            onChoose: (match, index, targetId) =>
              void run('edit', async () => void (await action('resolve', { id: activePlan.id, sourceId: match.source.id, targetId, index }))),
            onAccept: (match, index) =>
              void run('edit', async () => void (await action('accept', { id: activePlan.id, sourceId: match.source.id, index }))),
            onSkip: (match, index) =>
              void run('edit', async () => void (await action('skip', { id: activePlan.id, sourceId: match.source.id, index }))),
            onFind: (issue) =>
              void run('edit', async () => void (await action('find-replacements', { id: activePlan.id, issueId: issue.id }))),
            onKeep: (issue) =>
              void run('edit', async () => void (await action('keep', { id: activePlan.id, issueId: issue.id }))),
            onRepair: (issue, targetId) =>
              void run('edit', async () => {
                const result = await action<{ manualRemoval: boolean }>('repair', { id: activePlan.id, issueId: issue.id, targetId })
                setNotice(
                  result.manualRemoval
                    ? 'Replacement added. Apple’s API cannot remove tracks, so remove the old entry in Apple Music.'
                    : 'Entry replaced.',
                )
              }),
          }}
        />
      )}
    </div>
  )
}
