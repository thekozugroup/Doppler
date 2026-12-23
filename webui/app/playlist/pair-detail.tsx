'use client'

import * as React from 'react'
import { useRouter, useSearchParams } from 'next/navigation'

import { ArrowRight, Check, MoreHoriz, Refresh, WarningCircle } from '@/components/icons'
import { action, readBridge, type Snapshot } from '@/components/sync/api'
import { PairForm } from '@/components/sync/pair-form'
import { Review } from '@/components/sync/review'
import { ServicesLink } from '@/components/sync/services-link'
import { TrackLegend, TrackList, type TrackItem } from '@/components/track-list'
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
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Skeleton } from '@/components/ui/skeleton'
import { refreshBridge } from '@/hooks/use-bridge'
import { actionError, errorMessage } from '@/lib/api'
import { releaseLine } from '@/lib/bridge/era'
import { applyFailed } from '@/lib/bridge/outcome'
import {
  otherProvider,
  providerName,
  type Comparison,
  type Pair,
  type Plan,
} from '@/lib/bridge/types'
import {
  entryStatus,
  mentionsReconnect,
  removalsByHand,
  toReview,
  waitingLabel,
  type Entry,
} from '@/lib/entries'
import { restoreLostFocus } from '@/lib/focus'
import { formatCount, formatRelativeInline } from '@/lib/format'
import { songRows, type SongRow } from '@/lib/lines'
import { notifySuccess } from '@/lib/notify'
import { cn } from '@/lib/utils'
import { DownloadSection } from './download-detail'
import { BackLink, PlaylistHead } from './playlist-view'

const autoLabel = (pair: Pair) =>
  pair.auto === 'all'
    ? 'added and removed automatically'
    : pair.auto === 'additions'
      ? 'verified tracks added automatically'
      : 'you review everything'

/** One row of the track list, from one row of the comparison. */
function trackItem(row: SongRow, index: number, pair: Pair, byHand: boolean): TrackItem {
  const track = row.apple || row.youtube!
  const destination = providerName(otherProvider(pair.source))
  const note =
    row.state === 'add'
      ? `Ready to add to ${destination}`
      : row.state === 'remove'
        ? byHand
          ? `Remove yourself in ${destination}`
          : `Ready to remove from ${destination}`
        : row.state === 'conflict'
          ? 'To decide'
          : row.state === 'moved'
            ? `Position ${row.applePosition} on Apple Music, ${row.youtubePosition} on YouTube Music`
            : row.state === 'only'
              ? `Only on ${providerName(row.apple ? 'apple' : 'youtube')}`
              : ''
  return {
    key: `${index}:${track.id}`,
    position: pair.source === 'apple' ? row.applePosition : row.youtubePosition,
    artwork: row.apple?.artwork || row.youtube?.artwork,
    title: track.title,
    meta: [track.artist, releaseLine(track)].filter(Boolean).join(' · '),
    state: row.state,
    note,
  }
}

const readComparison = (pairId: string) =>
  readBridge<Comparison>(
    `?compare=${encodeURIComponent(pairId)}`,
    'The tracks could not be loaded. Try again.',
  )

// A comparison asked for before this component is drawn, so it does not wait
// for the sync state to answer first. Used once, and only while it is recent.
let early: { pairId: string; at: number; read: Promise<Comparison> } | null = null
/** Starts reading the comparison of the pair named in the address, when the page opens. */
export function startComparison(pairId: string) {
  const read = readComparison(pairId)
  // A failure is reported by the component that takes the read over.
  read.catch(() => {})
  early = { pairId, at: Date.now(), read }
}
function takeEarly(pairId: string): Promise<Comparison> | null {
  const started = early
  early = null
  return started && started.pairId === pairId && Date.now() - started.at < 15_000
    ? started.read
    : null
}

/**
 * Both playlists as they were at the last check that finished. Read again when
 * `stamp` changes. `saved` holds the times the pair's state gives for the last
 * check and the last apply; it is empty when the comparison is not expected to
 * carry one of them.
 */
function useComparison(pairId: string, stamp: string, saved: string[]) {
  const [data, setData] = React.useState<Comparison | null>(null)
  const [error, setError] = React.useState('')
  const [loading, setLoading] = React.useState(true)
  // Only the answer to the latest request is shown.
  const request = React.useRef(0)
  const savedNow = React.useRef(saved)
  React.useEffect(() => {
    savedNow.current = saved
  })
  const load = React.useCallback(async () => {
    const mine = ++request.current
    setLoading(true)
    try {
      const started = takeEarly(pairId)
      let result = await (started ?? readComparison(pairId))
      // The early read was asked for apart from the sync state. A check saved
      // between the two leaves it one check behind, so it is read once more.
      const expected = savedNow.current
      if (
        started &&
        mine === request.current &&
        expected.length > 0 &&
        !expected.includes(result.checkedAt ?? '')
      )
        result = await readComparison(pairId)
      if (mine === request.current) {
        setData(result)
        setError('')
      }
    } catch (err) {
      if (mine === request.current)
        setError(errorMessage(err, 'The tracks could not be loaded. Try again.'))
    } finally {
      if (mine === request.current) setLoading(false)
    }
  }, [pairId])
  React.useEffect(() => {
    void load()
    return () => {
      request.current += 1
    }
  }, [load, stamp])
  return { data, error, loading, load }
}

export function PairDetail({
  entry,
  pair,
  snapshot,
}: {
  entry: Entry
  pair: Pair
  snapshot: Snapshot
}) {
  const router = useRouter()
  const params = useSearchParams()
  const plan = entry.plan
  const [busy, setBusy] = React.useState('')
  // One action at a time: the server does one thing at a time too.
  const running = React.useRef(false)
  // Set by a successful Apply: focus is given once the page shows what is left.
  const applied = React.useRef(false)
  // What the last action failed with, and where on the page it is said.
  const [failure, setFailure] = React.useState<{ text: string; at: 'head' | 'review' } | null>(null)
  // What the last action on a listed track did. It is shown outside the list
  // of changes, so it is still on the page when that action emptied the list.
  const [note, setNote] = React.useState('')
  // A track skipped or kept is remembered and not offered again. How to undo
  // that is said once such a decision has gone through, not before, and not
  // when it failed. `listed` is a decision whose track stays in the list.
  const [remembered, setRemembered] = React.useState<'' | 'listed' | 'gone'>('')
  // Where focus goes once the running action has ended, when not to the next
  // row: the list of removals, or the note when only the note names the track.
  const [land, setLand] = React.useState<'removals' | 'note' | undefined>()
  const outcome = React.useRef<HTMLDivElement>(null)
  const noteText = React.useRef<HTMLParagraphElement>(null)
  // Set as an action on a listed track starts: what it reported is brought
  // into view once the page shows what is left.
  const rowAction = React.useRef(false)
  const [panel, setPanel] = React.useState<'options' | 'remove' | null>(null)
  const [removing, setRemoving] = React.useState(false)
  const [removeError, setRemoveError] = React.useState('')

  const source = providerName(pair.source)
  const destination = providerName(otherProvider(pair.source))
  const missing = (['apple', 'youtube'] as const)
    .filter((provider) => !snapshot.connections[provider])
    .map(providerName)
    .join(' and ')
  const ready = !missing
  const waiting = toReview(plan)
  const status = entryStatus(entry)
  const checking = busy === 'check'

  // Every check, apply and decision changes what the comparison holds.
  const comparison = useComparison(
    pair.id,
    [pair.checkedAt, pair.syncedAt, plan?.id, plan?.state].join('|'),
    // A check that failed sets the pair's time and leaves the comparison as it was.
    pair.error ? [] : [pair.checkedAt, pair.syncedAt].filter((at): at is string => Boolean(at)),
  )
  const rows = React.useMemo(
    () => (comparison.data?.checkedAt ? songRows(comparison.data, plan, pair) : []),
    [comparison.data, plan, pair],
  )
  const items = React.useMemo(
    () => rows.map((row, index) => trackItem(row, index, pair, removalsByHand(plan))),
    [rows, pair, plan],
  )

  const run = async (key: string, fn: () => Promise<void>, what: string, at: 'head' | 'review') => {
    if (running.current) return
    running.current = true
    setFailure(null)
    setNote('')
    setLand(undefined)
    // The reminder stays while tracks are being decided, so the rows do not
    // move under the pointer. Anything else that is started ends it.
    if (at === 'head' || key === 'apply') setRemembered('')
    rowAction.current = at === 'review' && key !== 'apply'
    setBusy(key)
    let failed = ''
    try {
      await fn()
    } catch (err) {
      failed = actionError(err, what)
    } finally {
      const latest = await refreshBridge()
      const now = latest?.pairs.find((item) => item.id === pair.id)
      // A failed check is stored with the sync and shown under its name, so it is not said twice.
      if (failed && now?.error !== failed) setFailure({ text: failed, at })
      running.current = false
      setBusy('')
    }
  }
  const check = () =>
    run(
      'check',
      async () => {
        const result = await action<Plan>('preview', { id: pair.id })
        const found = waitingLabel(result)
        notifySuccess(
          found ? `${found}.` : 'The same on both services. Nothing to add, remove or decide.',
        )
      },
      'The check did not finish.',
      'head',
    )
  const toggle = () =>
    run(
      'toggle',
      async () => {
        await action('toggle', { id: pair.id })
        notifySuccess(`Hourly checks ${pair.enabled ? 'paused' : 'resumed'}.`)
      },
      pair.enabled ? 'Hourly checks were not paused.' : 'Hourly checks were not resumed.',
      'head',
    )
  const decide = (
    key: string,
    name: string,
    data: Record<string, unknown>,
    what: string,
    after?: 'listed' | 'gone',
  ) =>
    void run(
      key,
      async () => {
        await action(name, { id: plan?.id, ...data })
        if (after) setRemembered(after)
      },
      what,
      'review',
    )

  // A sync that was just created shows nothing useful until its first check.
  const isNew = params.get('new') === '1'
  React.useEffect(() => {
    if (!isNew) return
    router.replace(entry.href, { scroll: false })
    if (ready && !pair.checkedAt) void check()
    // Once, for the address this page was opened with.
  }, [isNew])

  const remove = async () => {
    setRemoveError('')
    setRemoving(true)
    try {
      await action('remove', { id: pair.id })
      notifySuccess(
        entry.playlist
          ? `Sync removed for “${pair.name}”. It is still downloaded.`
          : `“${pair.name}” removed.`,
      )
      router.push('/')
      void refreshBridge()
    } catch (err) {
      setRemoveError(actionError(err, 'The sync was not removed.'))
      setRemoving(false)
    }
  }
  const closePanel = () => {
    setPanel(null)
    setRemoveError('')
  }

  const facts = [
    `${pair.mode === 'mirror' ? 'Additions and removals' : 'Additions only'}, ${autoLabel(pair)}`,
    pair.checkedAt
      ? applyFailed(pair, plan)
        ? `checked ${formatRelativeInline(pair.checkedAt)}`
        : pair.error
          ? // The status line above already says the last check failed; this is when.
            `last tried ${formatRelativeInline(pair.checkedAt)}`
          : `checked ${formatRelativeInline(pair.checkedAt)}`
      : 'not checked yet',
  ]
  const exceptions = [
    pair.enabled ? null : 'Hourly checks are paused',
    pair.eraCheck === false ? 'library rules are off' : null,
  ].filter(Boolean) as string[]
  const events = snapshot.events.filter((event) => event.pairId === pair.id).slice(0, 5)

  // What is waiting for the person comes first; the full track list follows it.
  const reviewing = Boolean(plan && (waiting > 0 || plan.state !== 'pending'))
  // After Apply the lists it was pressed in are gone or shorter. Once the
  // state has been read again, focus goes to the heading of what is left:
  // the changes when problem tracks still wait, the track list when nothing
  // does. The mark is cleared either way, so a later decision moves nothing.
  React.useEffect(() => {
    if (busy || !applied.current) return
    applied.current = false
    document.getElementById(reviewing ? 'decisions-title' : 'tracks-title')?.focus()
  }, [busy, reviewing])
  // What an action on a listed track reported can be above what is in view,
  // and the action can remove the control that had focus. As it is reported
  // it is scrolled to. As the action ends, focus has a place again and the
  // report is still in view:
  // - when only the note names the track to remove, focus goes to the note;
  // - when the action emptied the list of changes, focus goes to the Tracks
  //   heading, which is then the next thing on the page;
  // - otherwise the list of changes has moved focus to the next row.
  // Focus is given without scrolling. Then the focused element is scrolled
  // into view, and the report after it, each no further than needed: both
  // are in view when they fit, and the focused element is when they do not
  // (a report that takes focus itself is then the focused element).
  React.useEffect(() => {
    if (note || remembered) outcome.current?.scrollIntoView({ block: 'nearest' })
  }, [note, remembered])
  const failed = Boolean(failure)
  React.useEffect(() => {
    if (busy || !rowAction.current) return
    rowAction.current = false
    if (land === 'note' && noteText.current) {
      noteText.current.focus({ preventScroll: true })
      noteText.current.scrollIntoView({ block: 'nearest' })
      return
    }
    const focused = document.activeElement
    if (!reviewing && (!focused || focused === document.body)) {
      const heading = document.getElementById('tracks-title')
      heading?.focus({ preventScroll: true })
      heading?.scrollIntoView({ block: 'nearest' })
    }
    // What failed is said in the list of changes, which scrolls to it.
    if (!failed && outcome.current?.childElementCount)
      outcome.current.scrollIntoView({ block: 'nearest' })
    // The focused control must stay in view: it is scrolled last, so it is
    // the one shown when the report and the control do not both fit.
    const now = document.activeElement
    if (now instanceof HTMLElement && now !== document.body)
      now.scrollIntoView({ block: 'nearest' })
  }, [busy, reviewing, land, failed])
  const tracks = (
    <section aria-labelledby="tracks-title">
      <h2 id="tracks-title" tabIndex={-1} className="section-title">
        Tracks
      </h2>
      {comparison.error ? (
        <div role="alert" className="space-y-3">
          <p className="form-error">{comparison.error}</p>
          <Button
            variant="secondary"
            size="sm"
            pending={comparison.loading}
            onClick={() => void comparison.load()}
          >
            {comparison.loading ? 'Loading…' : 'Try again'}
          </Button>
        </div>
      ) : !comparison.data ? (
        <div className="space-y-2" aria-busy="true" aria-label="Loading tracks">
          <Skeleton className="h-28" />
          <Skeleton className="h-14" />
          <Skeleton className="h-14" />
        </div>
      ) : !comparison.data.checkedAt ? (
        <div className="empty-state" role="status">
          <p>
            {checking
              ? 'Reading both playlists. The tracks appear when the check finishes.'
              : pair.error
                ? 'Tracks appear after a check succeeds.'
                : 'No check has finished yet. Select Check now to list the tracks.'}
          </p>
        </div>
      ) : (
        <>
          <TrackLegend rows={rows} byHand={removalsByHand(plan)} />
          <TrackList items={items} covers />
        </>
      )}
    </section>
  )

  return (
    <div className="page page-wide">
      <BackLink />
      <PlaylistHead
        name={pair.name}
        artwork={entry.artwork}
        actions={
          <>
            <Button
              variant="secondary"
              busy={Boolean(busy) || !ready}
              pending={checking}
              aria-describedby={ready ? undefined : 'reconnect-note'}
              onClick={() => void check()}
            >
              {checking ? null : <Refresh />}
              {checking ? 'Checking…' : 'Check now'}
            </Button>
            <DropdownMenu modal={false}>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon" aria-label="More actions">
                  <MoreHoriz />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start">
                <DropdownMenuItem onSelect={() => setPanel('options')}>
                  Sync options
                </DropdownMenuItem>
                <DropdownMenuItem disabled={Boolean(busy)} onSelect={() => void toggle()}>
                  {pair.enabled ? 'Pause hourly checks' : 'Resume hourly checks'}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem className="text-destructive" onSelect={() => setPanel('remove')}>
                  Remove sync
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </>
        }
      >
        <p className="pair-route">
          <span translate="no">{source}</span>
          <ArrowRight className="size-3.5" aria-label="to" />
          <span translate="no">{destination}</span>
          {pair.sourceName !== pair.destinationName ? (
            <span className="truncate">({pair.destinationName})</span>
          ) : null}
        </p>
        <p className={cn('status mt-2 flex w-fit', status.tone)}>
          {waiting ? (
            <a href="#decisions" className="text-link">
              {status.label}
            </a>
          ) : (
            status.label
          )}
        </p>
        <p className="pair-facts tnum">{facts.join(' · ')}</p>
        {exceptions.length > 0 ? (
          <p className="status status-warn mt-1.5 flex w-fit">
            {exceptions.join(' · ').replace(/^./, (first) => first.toUpperCase())}
          </p>
        ) : null}
        {ready ? null : (
          <p id="reconnect-note" className="section-note mt-1.5">
            Reconnect {missing} to check this playlist.
          </p>
        )}
        {/* Always here, so the words are announced when they appear. */}
        <p role="status" className={busy === 'toggle' ? 'status status-busy mt-1.5' : 'sr-only'}>
          {busy === 'toggle'
            ? pair.enabled
              ? 'Pausing hourly checks…'
              : 'Resuming hourly checks…'
            : ''}
        </p>
        {pair.error ? (
          <p role="alert" className="row-error">
            {pair.error}
          </p>
        ) : plan?.error && plan.state !== 'pending' ? (
          // Changes that could not be applied are no longer offered, so the reason is kept here.
          <p role="alert" className="row-error">
            {plan.error}
          </p>
        ) : null}
        {failure?.at === 'head' ? (
          <p role="alert" className="row-error">
            {failure.text}
          </p>
        ) : null}
        {/* The fix is one click from the reason. */}
        {!ready ||
        mentionsReconnect(pair.error) ||
        (failure?.at === 'head' && mentionsReconnect(failure.text)) ? (
          <ServicesLink className="mt-2" />
        ) : null}
      </PlaylistHead>

      {/* Always here, so what an action reported is announced when it appears, and stays when the list of changes below it goes. It changes only when an action is taken. */}
      <div ref={outcome} role="status" className="-mb-6 space-y-2 empty:hidden">
        {note ? (
          <p ref={noteText} tabIndex={-1} className="inline-note">
            {note}
          </p>
        ) : null}
        {remembered ? (
          <p className="form-help">
            {remembered === 'listed'
              ? 'Your decision is remembered. To undo it, open Sync options and turn on the Forget switch.'
              : 'Your decision is remembered, so the track is not listed again. To undo that, open Sync options and turn on the Forget switch.'}
          </p>
        ) : null}
      </div>

      {reviewing ? null : tracks}

      {plan && reviewing ? (
        <Review
          plan={plan}
          pair={pair}
          error={failure?.at === 'review' ? failure.text : ''}
          land={land}
          reconnect={missing}
          busy={busy}
          handlers={{
            // The button that starts it can be gone once the check has finished.
            onCheck: () => void check().then(restoreLostFocus),
            onApply: () =>
              void run(
                'apply',
                async () => {
                  const result = await action<{ added: number; removed: number }>('apply', {
                    id: plan.id,
                  })
                  // Focus is given when the state has been read again (see
                  // the effect above): what is left decides where it goes.
                  applied.current = true
                  notifySuccess(
                    `Added ${formatCount(result.added, 'track')}, removed ${formatCount(result.removed, 'track')}.${pair.downloadUrl && result.added ? ` The new ${result.added === 1 ? 'track' : 'tracks'} will be downloaded.` : ''}`,
                  )
                },
                'The changes were not applied.',
                'review',
              ),
            onChoose: (match, index, targetId) =>
              decide(
                `choose:${index}`,
                'resolve',
                { sourceId: match.source.id, targetId, index },
                'Your choice was not saved.',
              ),
            onAccept: (match, index) =>
              decide(
                `accept:${index}`,
                'accept',
                { sourceId: match.source.id, index },
                'The recording was not kept.',
                'listed',
              ),
            onSkip: (match, index) =>
              decide(
                `skip:${index}`,
                'skip',
                { sourceId: match.source.id, index },
                'Your decision was not saved.',
                'gone',
              ),
            onFind: (issue, query) =>
              decide(
                `find:${issue.id}`,
                'find-replacements',
                { issueId: issue.id, query },
                'The search did not finish.',
              ),
            onSearch: (match, index, query) =>
              decide(
                `search:${index}`,
                'search',
                { sourceId: match.source.id, index, query },
                'The search did not finish.',
              ),
            onKeep: (issue) =>
              decide(
                `keep:${issue.id}`,
                'keep',
                { issueId: issue.id },
                'Your decision was not saved.',
                'gone',
              ),
            onRepair: (issue, targetId) =>
              void run(
                `repair:${issue.id}`,
                async () => {
                  const result = await action<{
                    manualRemoval: boolean
                    keptExisting?: boolean
                    recheckFailed?: boolean
                    message?: string
                  }>('repair', {
                    id: plan.id,
                    issueId: issue.id,
                    targetId,
                  })
                  // The track was replaced even when the check after it failed.
                  if (result.recheckFailed && result.message) return setNote(result.message)
                  // The old track is listed for the person to remove only when its
                  // playlist is the one copied to: that list is then where to go next.
                  // On the playlist copied from, the note is the only place that names it.
                  if (result.manualRemoval) setLand(issue.side === 'source' ? 'note' : 'removals')
                  const kept = result.keptExisting
                  // The old track is listed below only when its playlist is the one copied to.
                  const service = providerName(
                    issue.side === 'source' ? pair.source : otherProvider(pair.source),
                  )
                  // On the playlist copied from the old track is not listed, so the note names it.
                  const title = issue.now?.title ?? issue.was?.title
                  const old =
                    issue.side === 'source'
                      ? title
                        ? `Remove “${title}” yourself in ${service}.`
                        : `Remove the old track yourself in ${service}.`
                      : `Remove the old track yourself in ${service}. It is listed below.`
                  setNote(
                    result.manualRemoval
                      ? `${kept ? 'Kept the recording already in the playlist' : 'Replacement added'}. ${old}`
                      : kept
                        ? 'Kept the recording already in the playlist and removed the old one.'
                        : 'Track replaced.',
                  )
                },
                'The track was not replaced.',
                'review',
              ),
          }}
        />
      ) : null}

      {reviewing ? tracks : null}

      {entry.playlist ? <DownloadSection playlist={entry.playlist} /> : null}

      {events.length > 0 ? (
        <section aria-labelledby="recent-title">
          <h2 id="recent-title" className="section-title">
            Recent changes
          </h2>
          <ul className="group-list">
            {events.map((event) => (
              <li key={event.id} className="event-row wrap-anywhere">
                {event.status === 'success' ? (
                  <Check className="mt-0.5 size-4 text-success" aria-label="Succeeded" />
                ) : (
                  <WarningCircle className="mt-0.5 size-4 text-destructive" aria-label="Failed" />
                )}
                <p className="min-w-0 flex-1">{event.message}</p>
                <time className="track-meta tnum shrink-0" dateTime={event.at}>
                  {formatRelativeInline(event.at)}
                </time>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {panel === 'options' ? (
        <PairForm
          pair={pair}
          verifierOn={snapshot.ai.enabled}
          held={Boolean(busy)}
          onClose={closePanel}
          // Saving options discards the changes that were waiting, because
          // they were worked out under the old options. The dialog says so.
          waiting={waiting}
          onSaved={(text) => {
            closePanel()
            // What was said about the old list, and how to undo a decision, no longer applies.
            setNote('')
            setRemembered('')
            notifySuccess(waiting > 0 ? `${text} The listed changes were cleared.` : text)
            void refreshBridge()
          }}
        />
      ) : null}
      {panel === 'remove' ? (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open && !removing) closePanel()
          }}
        >
          <DialogContent busy={removing}>
            <DialogHeader>
              <DialogTitle>Remove sync for “{pair.name}”?</DialogTitle>
              <DialogDescription>
                Hourly checks stop, and the listed changes and remembered decisions are deleted. The
                playlists on both services, and anything already downloaded, are not changed.
              </DialogDescription>
            </DialogHeader>
            {removeError ? (
              <p role="alert" className="form-error">
                {removeError}
              </p>
            ) : null}
            <DialogFooter>
              {busy ? (
                <p id="remove-held" className="track-meta">
                  Another action is running. Remove the sync when it finishes.
                </p>
              ) : null}
              <Button variant="secondary" busy={removing} onClick={closePanel}>
                Cancel
              </Button>
              <Button
                variant="destructive"
                pending={removing}
                busy={Boolean(busy)}
                aria-describedby={busy ? 'remove-held' : undefined}
                onClick={() => void remove()}
              >
                {removing ? 'Removing…' : 'Remove sync'}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : null}
    </div>
  )
}
