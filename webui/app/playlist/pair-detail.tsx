'use client'

import * as React from 'react'

import { Reason } from '@/components/reason'
import { useRouter, useSearchParams } from 'next/navigation'

import { ArrowRight, Check, MoreHoriz, Refresh, WarningCircle } from '@/components/icons'
import { action, readBridge, type Snapshot } from '@/components/sync/api'
import { RowError } from '@/components/row-error'
import { PairForm } from '@/components/sync/pair-form'
import { barFailure, Review } from '@/components/sync/review'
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
import { useTryAgain } from '@/components/use-try-again'
import { useNow } from '@/components/use-now'
import {
  applyEnded,
  applyReported,
  applyStarted,
  checkEnded,
  checkStarted,
  refreshBridge,
  useBridge,
} from '@/hooks/use-bridge'
import { ApiError, actionError, errorMessage, notKnown, outcomeUnknown } from '@/lib/api'
import { releaseLine } from '@/lib/bridge/era'
import { applyFailed } from '@/lib/bridge/outcome'
import {
  otherProvider,
  providerName,
  type Comparison,
  type Pair,
  type Plan,
  type Issue,
  type Match,
} from '@/lib/bridge/types'
import {
  additionRows,
  entryStatus,
  mentionsReconnect,
  removalsByHand,
  searchOutcome,
  toReview,
  waitingLabel,
  type Entry,
  type SearchOutcome,
  reviewShown,
} from '@/lib/entries'
import { restoreLostFocus, showCheckFailure } from '@/lib/focus'
import { changedText, formatCount, formatRelativeInline } from '@/lib/format'
import { songRows, type SongRow } from '@/lib/lines'
import { notifyError, notifySuccess } from '@/lib/notify'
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

// Said to screen readers only. That decisions can be forgotten is on the page, under the heading of the changes.
const REMEMBERED = {
  listed: 'Your decision is remembered.',
  gone: 'Your decision is remembered, so the track is not listed again.',
}

/** A status that is explained further down the page, as a link to that place. When it leaves it hands its focus to the status that takes its place. */
function StatusLink({ href, children }: { href: string; children: React.ReactNode }) {
  const link = React.useRef<HTMLAnchorElement>(null)
  React.useLayoutEffect(() => {
    const mine = link.current
    return () => {
      if (!mine || document.activeElement !== mine) return
      requestAnimationFrame(() => {
        if (document.activeElement && document.activeElement !== document.body) return
        document.getElementById('sync-status')?.focus({ preventScroll: true })
      })
    }
  }, [])
  return (
    <a ref={link} href={href} className="text-link">
      {children}
    </a>
  )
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
      // One that failed was asked for while the web UI could not answer.
      let result = await (started?.catch(() => readComparison(pairId)) ?? readComparison(pairId))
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
  return { data, error, loading, load, again: useTryAgain(load, loading, error) }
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
  const shown = React.useRef(true)
  React.useEffect(() => {
    shown.current = true
    return () => {
      shown.current = false
    }
  }, [])
  // Set by a successful Apply: focus is given once the page shows what is left.
  const applied = React.useRef(false)
  // What the last action failed with, and where on the page it is said.
  // `key` names the action, so the list of changes can say it at the row it was taken on.
  const [lastFailure, setFailure] = React.useState<{
    text: string
    key: string
    at: 'head' | 'review'
    /** Set when the request got no answer with a reason: what the sync was like when it was sent. */
    unsure?: string
    /** Shown instead once the web UI answers again: `text` says that it cannot be reached. */
    back?: string
  } | null>(null)
  // What the last action on a listed track did. It is shown outside the list
  // of changes, so it is still on the page when that action emptied the list.
  const [note, setNote] = React.useState('')
  // A track skipped or kept is remembered and not offered again. That is
  // announced once, after the first such decision of a visit has gone
  // through. It is not shown, so no row moves. `listed` is a decision whose
  // track stays in the list.
  const [remembered, setRemembered] = React.useState<'' | 'listed' | 'gone'>('')
  const reminded = React.useRef(false)
  // Where the last action was taken: up here, or in the list of changes.
  const [place, setPlace] = React.useState<'head' | 'review'>('head')
  // Count the failures in each place, so one with the same words as the last is announced again.
  const [attempts, setAttempts] = React.useState({ head: 0, review: 0 })
  // Where the list of changes was before a report above it appeared or went,
  // so the page can be scrolled by as much and the rows stay where they were.
  const held = React.useRef<number | null>(null)
  const lists = () => document.querySelector('#decisions .decision-lists')
  const hold = () => {
    held.current = lists()?.getBoundingClientRect().top ?? null
  }
  // The report is left wholly above the top bar or wholly below it, not cut
  // by it: the page is moved by the few pixels that takes. It is shown when
  // that keeps the control with focus clear of the top bar and the tab bar.
  const unclip = () => {
    const region = noteText.current?.getBoundingClientRect()
    // Where the bar that is seen ends. The header that holds it ends lower,
    // with room under the bar: the control with focus is kept clear of that too.
    const header = document.querySelector('header')
    const safe = header?.getBoundingClientRect().bottom ?? 0
    const bar = header?.firstElementChild?.getBoundingClientRect().bottom ?? safe
    if (!region?.height || region.top >= bar || region.bottom <= bar) return
    const tabs = [...document.querySelectorAll('nav')]
      .map((nav) => nav.getBoundingClientRect())
      .find((nav) => nav.height > 0 && nav.top > window.innerHeight / 2)
    const floor = tabs ? tabs.top : window.innerHeight
    const active = document.activeElement
    const focused = active && active !== document.body ? active.getBoundingClientRect() : null
    const clear = (by: number) =>
      !focused || (focused.top - by >= safe && focused.bottom - by <= floor)
    // Whole pixels, outwards, so no fraction of it is left under the bar.
    const shown = Math.floor(region.top - safe)
    const hidden = Math.ceil(region.bottom - bar)
    const by = [shown, hidden].find(clear)
    if (by !== undefined) window.scrollBy({ top: by, behavior: 'instant' })
  }
  const report = (text: string) => {
    hold()
    setNote(text)
  }
  // Where focus goes once the running action has ended, when not to the next
  // row: the list of removals, or the note when only the note names the track.
  const [land, setLand] = React.useState<'removals' | 'note' | undefined>()
  const noteText = React.useRef<HTMLParagraphElement>(null)
  // Set as an action on a listed track starts, for the effect that runs as it ends.
  const rowAction = React.useRef(false)
  // Kept from the start of the action: the state is read before it ends.
  const [pausing, setPausing] = React.useState(false)
  const [panel, setPanel] = React.useState<'options' | 'decisions' | 'remove' | null>(null)
  const [removing, setRemoving] = React.useState(false)
  const [removeError, setRemoveError] = React.useState('')

  const rowNames = additionRows(plan?.additions ?? [])
  const source = providerName(pair.source)
  const destination = providerName(otherProvider(pair.source))
  const missing = (['apple', 'youtube'] as const)
    .filter((provider) => !snapshot.connections[provider])
    .map(providerName)
    .join(' and ')
  const ready = !missing
  const waiting = toReview(plan)
  // Read again every minute: changes that pass 30 minutes stop reading as ready to apply.
  // A check can also have been started before this page was opened, by an agent
  // or by the hourly watcher. The server then refuses everything else, as it
  // does for one started here.
  const checking = busy === 'check' || Boolean(entry.checking)
  const elsewhere = checking && !busy
  // The server refuses the rest while it applies changes, as it does during a check.
  const working = Boolean(busy) || elsewhere || (plan?.state === 'applying' && !plan.lost)
  const status = entryStatus({ ...entry, checking }, false, useNow())
  // Changes with every check, apply and decision. A request that was cut off
  // may still have done its work: once the sync has moved on, what is shown
  // of it says more than "was not applied", which would then be false.
  const mark = [plan?.id, plan?.state, pair.checkedAt, pair.enabled].join('|')
  const away = Boolean(useBridge().error)
  const failure =
    lastFailure?.unsure !== undefined && lastFailure.unsure !== mark
      ? null
      : lastFailure?.back && !away
        ? { ...lastFailure, text: lastFailure.back }
        : lastFailure

  // Every check, apply and decision changes what the comparison holds.
  // It is the same until an apply has ended, and so is what each track waits for.
  const listed = React.useMemo(
    () => (plan?.state === 'applying' ? { ...plan, state: 'pending' as const } : plan),
    [plan],
  )
  const comparison = useComparison(
    pair.id,
    [pair.checkedAt, pair.syncedAt, plan?.id, listed?.state].join('|'),
    // A check that failed sets the pair's time and leaves the comparison as it was.
    pair.error ? [] : [pair.checkedAt, pair.syncedAt].filter((at): at is string => Boolean(at)),
  )
  const rows = React.useMemo(
    () => (comparison.data?.checkedAt ? songRows(comparison.data, listed, pair) : []),
    [comparison.data, listed, pair],
  )
  const items = React.useMemo(
    () => rows.map((row, index) => trackItem(row, index, pair, removalsByHand(listed))),
    [rows, pair, listed],
  )

  // `done` is called after an action that went through, with the state read after it.
  const run = async (
    key: string,
    fn: () => Promise<void>,
    what: string,
    at: 'head' | 'review',
    done?: (latest: Snapshot | null) => void,
  ) => {
    if (running.current) return
    running.current = true
    hold()
    // What the button at the bottom failed with stays under it while the same
    // is tried again.
    const again = at === 'review' && (key === 'apply' || key === 'check')
    setFailure((last) => (again && last?.at === at && last.key === key ? last : null))
    setNote('')
    setLand(undefined)
    // Anything else that is started ends the announcement of a decision.
    if (at === 'head' || key === 'apply') setRemembered('')
    rowAction.current = at === 'review' && !again
    setPlace(at)
    setBusy(key)
    const sent = mark
    let failed = ''
    let unsure = false
    let lost = false
    try {
      await fn()
    } catch (err) {
      failed = actionError(err, what)
      unsure = outcomeUnknown(err)
      lost = unsure && err instanceof ApiError && err.status === 0
    } finally {
      if (key === 'apply') applyEnded(!failed, unsure)
      const latest = await refreshBridge()
      if (key === 'check' && !latest) checkEnded(pair.id)
      // Whether the server did it cannot be told yet, but this page can be read.
      const back =
        notKnown(what) !== what
          ? `${notKnown(what)} No answer came. If nothing changes here in a moment, try again.`
          : `${what} No answer came. Try again.`
      if (unsure && latest && notKnown(what) !== what) failed = back
      // A check or a search has its own sentence. The page was just read, so
      // the web UI can be reached.
      else if (lost && latest) failed = back
      const now = latest?.pairs.find((item) => item.id === pair.id)
      // What is stored with the sync is shown under its name, next to the
      // button up there. It is said again only where the action was taken
      // further down, as the name is then out of view.
      setFailure(
        failed && (at === 'review' || now?.error !== failed)
          ? {
              text: failed,
              key,
              at,
              unsure: unsure ? sent : undefined,
              back: unsure && !latest ? back : undefined,
            }
          : null,
      )
      // The page was left: nothing there can say it. A check that failed is said on the card.
      if (failed && !shown.current && key !== 'check') notifyError(`${pair.name}: ${failed}`)
      // Under the name only the stored reason is counted: any other is a new element by itself.
      if (failed)
        setAttempts((last) => ({
          head: last.head + (now?.error === failed ? 1 : 0),
          review: last.review + (at === 'review' ? 1 : 0),
        }))
      if (!failed) done?.(latest ?? null)
      running.current = false
      setBusy('')
    }
  }
  const check = (at: 'head' | 'review' = 'head') =>
    run(
      'check',
      async () => {
        checkStarted(pair.id)
        const result = await action<Plan>('preview', { id: pair.id })
        const found = waitingLabel(result)
        notifySuccess(found ? `${found}.` : 'Checked. Nothing to add, remove or decide.')
      },
      'The check did not finish.',
      at,
    )
  const toggle = () => {
    setPausing(pair.enabled)
    return run(
      'toggle',
      async () => {
        await action('toggle', { id: pair.id })
        notifySuccess(`Hourly checks ${pair.enabled ? 'paused' : 'resumed'}.`)
      },
      pair.enabled ? 'Hourly checks were not paused.' : 'Hourly checks were not resumed.',
      'head',
    )
  }
  const decide = (
    key: string,
    name: string,
    data: Record<string, unknown>,
    what: string,
    after?: 'listed' | 'gone',
    done?: (latest: Snapshot | null) => void,
  ) =>
    void run(
      key,
      async () => {
        await action(name, { id: plan?.id, ...data })
        // Said after the first such decision of a visit, not after each one.
        if (!after || reminded.current) return
        reminded.current = true
        setRemembered(after)
      },
      what,
      'review',
      done,
    )

  /** Search for one row, and say what came of it. Nothing when the search failed. */
  const search = async (
    key: string,
    name: string,
    data: { query?: string } & Record<string, unknown>,
    before: Match | Issue,
    listed: (result: Plan) => Match | Issue | undefined,
  ) => {
    let outcome: SearchOutcome | undefined
    await run(
      key,
      async () => {
        const result = await action<Plan>(name, { id: plan?.id, ...data })
        outcome = searchOutcome(before, listed(result) ?? before, data.query)
      },
      'The search did not finish.',
      'review',
    )
    return outcome
  }

  // A sync that was just created shows nothing useful until its first check.
  const isNew = params.get('new') === '1'
  React.useEffect(() => {
    if (!isNew) return
    // Not through the router, which would name the tab after the page again.
    window.history.replaceState(null, '', entry.href)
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
      : // The status line above says that it was not checked.
        null,
  ].filter(Boolean)
  // Decisions the sync remembers. They are undone in Sync options.
  const decisions = (pair.skipped?.length ?? 0) + (pair.accepted?.length ?? 0)
  const exceptions = [
    pair.enabled ? null : 'Hourly checks are paused',
    pair.eraCheck === false ? 'library rules are off' : null,
  ].filter(Boolean) as string[]
  const events = snapshot.events.filter((event) => event.pairId === pair.id).slice(0, 5)

  // What is waiting for the person comes first; the full track list follows it.
  const reviewing = reviewShown(plan)
  // Changes that could not be applied are no longer offered, so the reason is kept under the name.
  const storedError = pair.error || (plan?.state !== 'pending' && plan?.error) || ''
  // The same words are announced at the button they are about, and only there.
  const saidBelow =
    reviewing &&
    ((place === 'review' && (checking || busy === 'apply')) ||
      barFailure(plan, failure?.at === 'review' ? failure : null, busy) === storedError)
  // After Apply the lists it was pressed in are gone or shorter. Once the
  // state has been read again, focus goes to the heading of what is left:
  // the changes when problem tracks still wait, the track list when nothing
  // does. The mark is cleared either way, so a later decision moves nothing.
  React.useEffect(() => {
    if (busy || !applied.current) return
    applied.current = false
    document.getElementById(reviewing ? 'decisions-title' : 'tracks-title')?.focus()
  }, [busy, reviewing])
  // Changes that were applied without this page getting the answer: the
  // request was cut off, or an hourly check applies them. How it ended is said
  // here, as the list only leaves. A failure is said by its own reason.
  const applying = React.useRef<{ syncedAt?: string; id?: string } | null>(null)
  const cutOff = lastFailure?.key === 'apply' ? lastFailure.unsure : undefined
  React.useEffect(() => {
    // Until its answer is here. One that went through is reported by the
    // answer. One that is refused can be so because an earlier one, whose
    // answer was lost, had done the work: that is then said.
    if (busy === 'apply') return
    if (plan?.state === 'applying' || cutOff === mark) {
      applying.current ??= { syncedAt: pair.syncedAt, id: plan?.id }
      return
    }
    const before: typeof applying.current = applying.current ?? (cutOff !== undefined ? {} : null)
    applying.current = null
    if (cutOff !== undefined) setFailure(null)
    if (
      before &&
      !applyReported(before.id) &&
      plan?.state !== 'failed' &&
      pair.syncedAt !== before.syncedAt
    )
      notifySuccess('The changes were applied.')
  }, [busy, plan?.state, plan?.id, mark, cutOff, pair.syncedAt])
  // The same for hourly checks that were paused or resumed without an answer.
  const cutOffToggle = lastFailure?.key === 'toggle' ? lastFailure.unsure : undefined
  const wasEnabled = React.useRef(pair.enabled)
  React.useEffect(() => {
    if (busy === 'toggle') return
    const changed = wasEnabled.current !== pair.enabled
    wasEnabled.current = pair.enabled
    if (!changed || cutOffToggle === undefined) return
    setFailure(null)
    notifySuccess(`Hourly checks ${pair.enabled ? 'resumed' : 'paused'}.`)
  }, [busy, pair.enabled, cutOffToggle])
  // A report appears above the list of changes, or leaves. The page is
  // scrolled by as much as that moved the list, so the rows stay where they
  // were. Nothing is done when the browser has already kept them there. The
  // place noted is good for the next draw only, so this runs after each one.
  React.useLayoutEffect(() => {
    const before = held.current
    held.current = null
    if (before === null) return
    const now = lists()?.getBoundingClientRect().top
    if (now === undefined || now === before) return
    window.scrollBy({ top: now - before, behavior: 'instant' })
    unclip()
  })
  // As an action on a listed track ends, focus has a place again, and the
  // page is not scrolled unless that place is out of view:
  // - when only the note names the track to remove, focus goes to the note;
  // - when the action emptied the list of changes, focus goes to the Tracks
  //   heading, which is then the next thing on the page, under the report;
  // - otherwise the list of changes has moved focus to the next row, and
  //   scrolled no further than that control needs to be clear of the top bar
  //   and the tab bar.
  // The report above the list of changes is announced by its status region.
  // The page is not scrolled to it: the row leaving the list is what is seen.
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
      noteText.current?.scrollIntoView({ block: 'nearest' })
      return
    }
    // The list of changes has scrolled for the control it gave focus to.
    unclip()
  }, [busy, reviewing, land])
  const tracks = (
    <section aria-labelledby="tracks-title">
      <h2 id="tracks-title" tabIndex={-1} className="section-title">
        Tracks
      </h2>
      {comparison.error ? (
        <div role="alert" className={cn('space-y-3', comparison.data && 'mb-6')}>
          <p className="form-error">
            {comparison.data ? (
              'The track list could not be updated. It is from the check before.'
            ) : (
              <Reason>{comparison.error}</Reason>
            )}
          </p>
          <Button
            variant="secondary"
            size="sm"
            pending={comparison.loading}
            onClick={comparison.again}
          >
            {comparison.loading ? 'Loading…' : 'Try again'}
          </Button>
        </div>
      ) : null}
      {/* Tracks that were read before stay on the page when reading them again fails. */}
      {!comparison.data ? (
        comparison.error ? null : (
          <div className="space-y-2" aria-busy="true" aria-label="Loading tracks">
            <Skeleton className="h-28" />
            <Skeleton className="h-14" />
            <Skeleton className="h-14" />
          </div>
        )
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
          <TrackLegend rows={rows} byHand={removalsByHand(listed)} />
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
              id="check-now"
              variant="secondary"
              // Held while changes are being applied, by this page or by an hourly check.
              busy={working || !ready}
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
                <DropdownMenuItem disabled={working} onSelect={() => void toggle()}>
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
        <p id="sync-status" tabIndex={-1} className={cn('status mt-2 flex w-fit', status.tone)}>
          <span className={cn(status.also && 'status-links flex flex-wrap')}>
            {[status, ...(status.also ? [status.also] : [])].map((part, index) => (
              <span key={part.about ?? 'sync'}>
                {part.about ? (
                  <StatusLink href="#download-title">{part.label}</StatusLink>
                ) : waiting ? (
                  <StatusLink href="#decisions">{part.label}</StatusLink>
                ) : (
                  part.label
                )}
                {status.also && index === 0 ? <span className="whitespace-pre"> · </span> : null}
              </span>
            ))}
          </span>
        </p>
        <p className="pair-facts tnum">
          {facts.join(' · ')}
          {decisions > 0 ? (
            <>
              {' · '}
              {/* Opens Sync options where the decisions can be forgotten. */}
              <button
                type="button"
                className="text-link whitespace-nowrap"
                onClick={() => setPanel('decisions')}
              >
                {formatCount(decisions, 'remembered decision')}
              </button>
            </>
          ) : null}
        </p>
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
            ? pausing
              ? 'Pausing hourly checks…'
              : 'Resuming hourly checks…'
            : // The list of changes says it itself, when there is one.
              elsewhere && !(plan && reviewing)
              ? 'This playlist is being checked.'
              : ''}
        </p>
        {storedError ? (
          // While a check runs this is the reason of the last one. When it fails
          // again the reason is a new element, so it is announced again.
          <RowError
            key={attempts.head}
            id="sync-error"
            role={checking || saidBelow ? undefined : 'alert'}
            className={checking ? 'text-muted-foreground' : undefined}
          >
            {storedError}
          </RowError>
        ) : null}
        {failure?.at === 'head' ? <RowError role="alert">{failure.text}</RowError> : null}
        {/* The fix is one click from the reason. */}
        {!ready ||
        mentionsReconnect(pair.error) ||
        (failure?.at === 'head' && mentionsReconnect(failure.text)) ? (
          <ServicesLink className="mt-2" />
        ) : null}
      </PlaylistHead>

      {/* Always here, so what an action reported is announced when it appears, and stays when the list of changes below it goes. It changes only when an action is taken. */}
      <div role="status" className={cn('-mb-6', note ? '' : 'sr-only')}>
        {remembered ? <p className="sr-only">{REMEMBERED[remembered]}</p> : null}
        {note ? (
          <p ref={noteText} tabIndex={-1} className="inline-note">
            {note}
          </p>
        ) : null}
      </div>

      {plan && reviewing ? (
        <Review
          plan={plan}
          pair={pair}
          error={failure?.at === 'review' ? failure : null}
          attempt={attempts.review}
          land={land}
          reconnect={missing}
          busy={busy}
          elsewhere={elsewhere}
          handlers={{
            onCheck: () => void check('review').then(showCheckFailure),
            onApply: () =>
              void run(
                'apply',
                async () => {
                  applyStarted(plan.id)
                  const result = await action<{ added: number; removed: number; missed?: string }>(
                    'apply',
                    {
                      id: plan.id,
                    },
                  )
                  // Focus is given when the state has been read again (see
                  // the effect above): what is left decides where it goes.
                  applied.current = true
                  applying.current = null
                  const done = `${changedText(result.added, result.removed)}.${pair.downloadUrl && result.added ? ` The new ${result.added === 1 ? 'track' : 'tracks'} will be downloaded.` : ''}`
                  if (result.missed)
                    notifyError(`${result.added ? `${done} ` : ''}${result.missed}`)
                  else notifySuccess(done)
                },
                'The changes were not applied.',
                'review',
              ),
            onChoose: (match, index, targetId) =>
              decide(
                `choose:${rowNames[index]}`,
                'resolve',
                { sourceId: match.source.id, targetId, index },
                'Your choice was not saved.',
              ),
            onAccept: (match, index) =>
              decide(
                `accept:${rowNames[index]}`,
                'accept',
                { sourceId: match.source.id, index },
                'The recording was not kept.',
                'listed',
              ),
            onSkip: (match, index) =>
              decide(
                `skip:${rowNames[index]}`,
                'skip',
                { sourceId: match.source.id, index },
                'Your decision was not saved.',
                'gone',
                // A copy of the track that is already in the other playlist no
                // longer has a track to belong to, so a sync that also removes
                // lists it for removal. The report says so when the list grew.
                (latest) => {
                  const after = latest?.plans.find((item) => item.pairId === pair.id)
                  if (after?.state === 'pending' && after.removals.length > plan.removals.length)
                    report(
                      `This track is not added again. Its entry already in ${destination} is now listed for removal.`,
                    )
                },
              ),
            onFind: (issue, query) =>
              search(
                `find:${issue.id}`,
                'find-replacements',
                { issueId: issue.id, query },
                issue,
                (result) => result.issues?.find((item) => item.id === issue.id),
              ),
            onSearch: (match, index, query) =>
              search(
                `search:${rowNames[index]}`,
                'search',
                { sourceId: match.source.id, index, query },
                match,
                (result) => result.additions[index],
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
                  // A reminder about an earlier decision does not stay under what this did.
                  setRemembered('')
                  if (result.recheckFailed && result.message) return report(result.message)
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
                  report(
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

      {/* One place, with or without changes above it, so a control in it keeps focus when they leave. */}
      {tracks}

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

      {panel === 'options' || panel === 'decisions' ? (
        <PairForm
          toForget={panel === 'decisions'}
          pair={pair}
          verifierOn={snapshot.ai.enabled}
          held={working}
          onClose={closePanel}
          // Saving an option that the changes were worked out under discards
          // the changes that were waiting. The dialog says so beforehand.
          waiting={waiting}
          onSaved={(text, _created, cleared) => {
            closePanel()
            // What was said about the old list no longer applies.
            setNote('')
            setRemembered('')
            notifySuccess(
              cleared && waiting > 0 ? `${text} The listed changes were cleared.` : text,
            )
            // The link that opened the dialog goes with the decisions it counted.
            void refreshBridge().then(restoreLostFocus)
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
          <DialogContent busy={removing} className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle>Remove sync for “{pair.name}”?</DialogTitle>
              <DialogDescription>
                Hourly checks stop, and the listed changes and remembered decisions are deleted. The
                playlists on both services, and anything already downloaded, are not changed.
              </DialogDescription>
            </DialogHeader>
            {removeError ? (
              <p role="alert" className="form-error">
                <Reason>{removeError}</Reason>
              </p>
            ) : null}
            <DialogFooter>
              {working ? (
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
                busy={working}
                aria-describedby={working ? 'remove-held' : undefined}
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
