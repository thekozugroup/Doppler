'use client'

import * as React from 'react'
import Link from 'next/link'
import { Artwork } from '@/components/artwork'
import { ArrowRight, Spinner, WarningTriangle } from '@/components/icons'
import { RowError } from '@/components/row-error'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { releaseLine } from '@/lib/bridge/era'
import {
  additionReady,
  otherProvider,
  providerName,
  type Issue,
  type Match,
  type Pair,
  type Plan,
  type Track,
  PLAN_MAX_AGE_MS,
} from '@/lib/bridge/types'
import {
  additionRows,
  applyLabel,
  readyToApply,
  removalsByHand,
  unsearched,
  waitingNote,
  type SearchOutcome,
} from '@/lib/entries'
import { formatCount } from '@/lib/format'
import { useNow } from '../use-now'
import { TrackText, VerdictNote } from './track'

const candidateLabel = (track: Track) =>
  [track.title, track.artist, releaseLine(track)].filter(Boolean).join(' · ')

/**
 * `service` is the name of the service the tracks are on, or both names; `one`
 * says it is a single name. `other` names where the tracks stay: the other
 * service of the pair. When both list such tracks, they stay in both playlists.
 */
const ISSUE_GROUPS: Array<{
  kind: Issue['kind']
  title: string
  help(service: string, one: boolean, other: string): React.ReactNode
}> = [
  {
    kind: 'unavailable',
    title: 'No longer available',
    help: (service, one, other) =>
      `${service} still ${one ? 'lists' : 'list'} these tracks but can no longer play them. ${one ? `They are not removed from ${other}.` : 'They stay in both playlists.'} Replace one, or select Stop listing this.`,
  },
  {
    kind: 'changed',
    title: 'Changed by the service',
    help: (service) =>
      `${service} swapped these tracks for a different recording since the last check.`,
  },
  {
    kind: 'not-original',
    title: 'Flagged by your rules',
    help: () => (
      <>
        Already in a playlist, but flagged by your library rules. Where a recording that follows the
        rules was found, it is suggested as the replacement. Edit the rules in{' '}
        <Link href="/settings#rules" className="text-link">
          Settings
        </Link>
        .
      </>
    ),
  },
]

export interface ReviewHandlers {
  onApply(): void
  /** Read both playlists again: the same check as Check now at the top of the page. */
  onCheck(): void
  onChoose(match: Match, index: number, targetId: string): void
  onAccept(match: Match, index: number): void
  onSkip(match: Match, index: number): void
  /** With `query`, search for those words; without, for the track itself. Answers what came of it. */
  onFind(issue: Issue, query?: string): Promise<SearchOutcome | undefined>
  /** Search again for the recording an addition should use. */
  onSearch(match: Match, index: number, query?: string): Promise<SearchOutcome | undefined>
  onKeep(issue: Issue): void
  onRepair(issue: Issue, targetId: string): void
}

/** The track a row action applies to, for screen readers; the visible words stay as they are. */
const For = ({ title }: { title?: string }) => (
  <span className="sr-only">: {title || 'this track'}</span>
)

/**
 * A search of the service for one row: closed, a single quiet button; open, a
 * field for a song, artist or album. Searching with the field empty looks
 * for the track itself again, more widely, where its title is known.
 */
function RowSearch({
  title,
  service,
  busy,
  pending,
  onSearch,
  onEdit,
}: {
  /** Missing for a track nobody can name. It can only be searched for by words. */
  title?: string
  service: string
  busy: boolean
  pending: boolean
  onSearch(query?: string): void
  /** The words changed or the field was closed: what the last search brought no longer applies. */
  onEdit(): void
}) {
  const [open, setOpen] = React.useState(false)
  const [query, setQuery] = React.useState('')
  const [missing, setMissing] = React.useState(false)
  const field = React.useRef<HTMLInputElement>(null)
  // Words sent while something else was running. They are searched for once it ends.
  const [next, setNext] = React.useState<{ words: string }>()
  const sent = React.useRef<string>(undefined)
  const send = (words: string) => {
    sent.current = words
    onSearch(words || undefined)
  }
  React.useEffect(() => {
    if (busy || !next) return
    setNext(undefined)
    send(next.words)
  }, [busy, next])
  const id = React.useId()
  // Closing the field removes what had focus, so focus goes back to the button that opened it.
  const opener = React.useRef<HTMLButtonElement>(null)
  const closed = React.useRef(false)
  React.useEffect(() => {
    if (!open && closed.current) opener.current?.focus()
    closed.current = false
  }, [open])
  const close = () => {
    onEdit()
    setMissing(false)
    setNext(undefined)
    closed.current = true
    setOpen(false)
  }
  // Other words can be sent while a search runs, so the button is held only for the same ones.
  const searching = Boolean(next) || (pending && query.trim() === sent.current)
  if (!open)
    return (
      <Button ref={opener} size="sm" variant="ghost" busy={busy} onClick={() => setOpen(true)}>
        Search
        <For title={title} />
      </Button>
    )
  return (
    <form
      className="review-search"
      role="search"
      onSubmit={(event) => {
        event.preventDefault()
        const words = query.trim()
        if (!words && !title) {
          setMissing(true)
          field.current?.focus()
        } else if (busy) setNext({ words })
        else send(words)
      }}
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return
        // Escape closes this field only, not a layer it may sit in.
        event.preventDefault()
        event.stopPropagation()
        close()
      }}
    >
      <label htmlFor={id} className="review-label">
        Search <span translate="no">{service}</span>
        <For title={title} />
      </label>
      <Input
        ref={field}
        id={id}
        value={query}
        autoFocus
        onChange={(event) => {
          onEdit()
          setMissing(false)
          setNext(undefined)
          setQuery(event.target.value)
        }}
        placeholder="Song, artist or album"
        autoComplete="off"
        maxLength={200}
        aria-invalid={missing ? true : undefined}
        aria-describedby={missing ? `${id}-error ${id}-help` : `${id}-help`}
      />
      <div className="flex gap-2">
        <Button type="submit" size="field" variant="secondary" pending={searching}>
          {searching ? 'Searching…' : 'Search'}
        </Button>
        <Button size="field" variant="ghost" onClick={close}>
          Cancel
          <span className="sr-only"> search</span>
          <For title={title} />
        </Button>
      </div>
      {/* Below the buttons, so that the one just pressed stays where it is. */}
      {missing ? (
        <p id={`${id}-error`} role="alert" className="form-error basis-full">
          Enter a song, artist or album.
        </p>
      ) : null}
      <p id={`${id}-help`} className="form-help basis-full">
        {title ? 'Leave it empty to search for this track again, more widely. ' : ''}What is found
        is listed above.
      </p>
    </form>
  )
}

/** What the last search of a row brought. It is there from the start, so that it is announced. */
function useOutcome(busy: string) {
  const [text, setText] = React.useState('')
  // After the first search of a problem track the row itself shows what came of it.
  const [spokenOnly, setSpokenOnly] = React.useState(false)
  const edits = React.useRef(0)
  const line = React.useRef<HTMLParagraphElement>(null)
  // On a small screen it can end up under the tab bar.
  React.useEffect(() => {
    if (!text || spokenOnly) return
    const row = line.current?.closest('[data-row]')
    if (row?.contains(document.activeElement)) line.current?.scrollIntoView({ block: 'nearest' })
  }, [text, spokenOnly])
  // It is about the list as the search left it, so any later action ends it.
  React.useEffect(() => {
    if (busy) setText('')
  }, [busy])
  return {
    clear: () => {
      edits.current += 1
      setText('')
    },
    show: async (search: Promise<SearchOutcome | undefined>, first = false) => {
      const asked = edits.current
      setSpokenOnly(first)
      const outcome = await search
      // The words were changed meanwhile: that the old ones found nothing no longer matters.
      if (outcome && (outcome.changed || asked === edits.current)) setText(outcome.text)
    },
    line: (
      <p
        ref={line}
        role="status"
        className={spokenOnly ? 'sr-only' : 'text-footnote wrap-anywhere not-empty:mt-2'}
      >
        {text}
      </p>
    ),
  }
}

/** What an action on a row failed with, under the buttons of that row. */
const RowFailure = ({ text }: { text?: string }) =>
  text ? (
    <RowError role="alert" data-row-error>
      {text}
    </RowError>
  ) : null

/**
 * The row an action is named for. Row actions are named `kind:row`: the row of
 * an addition (see `additionRows`), or the id of a problem track.
 */
const ADDITION_ACTION = /^(?:choose|accept|skip|search):(.+)$/
const PROBLEM_ACTION = /^(?:find|keep|repair):(.+)$/

function Addition({
  match,
  index,
  row,
  service,
  busy,
  error,
  handlers,
}: {
  match: Match
  /** Its position in the list, which is what the server is told. */
  index: number
  /** Its name in the list. Actions on it are named after it. */
  row: string
  /** What the last action on this row failed with. */
  error?: string
  /** The service the recording is added to, which is the one searched. */
  service: string
  /** The action in progress, if any. Row actions are named `kind:row`. */
  busy: string
  handlers: ReviewHandlers
}) {
  const working = Boolean(busy)
  const outcome = useOutcome(busy)
  const selectId = React.useId()
  const suspect = match.verdict?.status === 'suspect' && !match.verdict.accepted
  // With more than one recording to pick from, the list shows the chosen one,
  // so it is not written out a second time above it.
  const choosable = match.candidates.length > (match.target ? 1 : 0)
  const choosing = busy === `choose:${row}`
  return (
    <li className="review-row" data-row={`add:${row}`}>
      <div className="review-track">
        <Artwork src={match.source.artwork || match.target?.artwork} className="size-10" />
        <TrackText track={match.source} />
      </div>
      <div className="review-target">
        {match.target && !choosable ? (
          <p className="track-meta flex items-start gap-1.5">
            <ArrowRight className="mt-0.5 size-3.5" aria-label="matched to" />
            <span className="text-foreground">{candidateLabel(match.target)}</span>
          </p>
        ) : null}
        {match.target ? null : (
          <p className="verdict verdict-suspect">
            <WarningTriangle />
            {waitingNote(match)}
          </p>
        )}
        <div className="review-actions">
          {choosable ? (
            <>
              <label htmlFor={selectId} className="review-label">
                Recording
                <For title={match.source.title} />
              </label>
              <Select
                value={match.target?.id || ''}
                onValueChange={(target) => handlers.onChoose(match, index, target)}
              >
                {/* Held while another action runs, as the buttons beside it are. */}
                <SelectTrigger id={selectId} busy={working} className="review-select">
                  <SelectValue placeholder="Choose a recording" />
                </SelectTrigger>
                <SelectContent className="review-options">
                  {match.candidates.map((candidate) => (
                    <SelectItem key={candidate.id} value={candidate.id}>
                      {candidateLabel(candidate)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {choosing ? (
                <p className="track-meta flex basis-full items-center gap-1.5">
                  <Spinner className="size-3.5" />
                  Saving your choice…
                </p>
              ) : null}
            </>
          ) : null}
          {match.target ? (
            <div className="basis-full">
              <VerdictNote verdict={match.verdict} />
            </div>
          ) : null}
          {suspect ? (
            <Button
              size="sm"
              variant="secondary"
              busy={working}
              pending={busy === `accept:${row}`}
              onClick={() => handlers.onAccept(match, index)}
            >
              {busy === `accept:${row}` ? 'Keeping…' : 'Keep this recording'}
              <For title={match.source.title} />
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="ghost"
            busy={working}
            pending={busy === `skip:${row}`}
            onClick={() => handlers.onSkip(match, index)}
          >
            {busy === `skip:${row}` ? 'Saving…' : 'Never add'}
            <For title={match.source.title} />
          </Button>
          <RowSearch
            title={match.source.title}
            service={service}
            busy={working}
            pending={busy === `search:${row}`}
            onSearch={(query) => void outcome.show(handlers.onSearch(match, index, query))}
            onEdit={outcome.clear}
          />
        </div>
        {outcome.line}
        <RowFailure text={error} />
      </div>
    </li>
  )
}

function Problem({
  issue,
  pair,
  busy,
  error,
  handlers,
}: {
  issue: Issue
  pair: Pair
  /** What the last action on this row failed with. */
  error?: string
  busy: string
  handlers: ReviewHandlers
}) {
  // The suggested recording starts out chosen. Nothing is replaced until
  // Replace track is pressed.
  const [choice, setChoice] = React.useState(issue.suggestedId || '')
  const [unchosen, setUnchosen] = React.useState(false)
  const outcome = useOutcome(busy)
  const suggested = issue.suggestedId
  React.useEffect(() => {
    setChoice((current) =>
      issue.candidates.some((candidate) => candidate.id === current) ? current : suggested || '',
    )
  }, [suggested, issue.candidates])
  const working = Boolean(busy)
  // Once any action runs, the reminder to choose first is out of date.
  React.useEffect(() => {
    if (busy) setUnchosen(false)
  }, [busy])
  const selectId = React.useId()
  const service = issue.side === 'source' ? pair.source : otherProvider(pair.source)
  const known = issue.was || issue.now
  return (
    <li className="review-row" data-row={`issue:${issue.id}`}>
      <div className="review-track">
        <Artwork src={(issue.now || issue.was)?.artwork} className="size-10" />
        <div className="min-w-0">
          <TrackText
            track={issue.kind === 'changed' ? issue.now : known}
            fallback="Unknown track. It was already unavailable at the first check."
          />
          <p className="track-meta mt-1">
            <span translate="no">{providerName(service)}</span> playlist,{' '}
            <span className="whitespace-nowrap">
              position <span className="tnum">{issue.position + 1}</span>
            </span>
            {issue.kind === 'changed' && issue.was ? <> · was {candidateLabel(issue.was)}</> : null}
          </p>
          <VerdictNote verdict={issue.verdict} />
        </div>
      </div>
      <div className="review-target">
        <div className="review-actions">
          {issue.searched ? (
            issue.candidates.length ? (
              <>
                <label htmlFor={selectId} className="review-label">
                  Replacement
                  <For title={known?.title} />
                </label>
                <Select
                  value={choice}
                  onValueChange={(value) => {
                    setChoice(value)
                    setUnchosen(false)
                    outcome.clear()
                  }}
                >
                  <SelectTrigger
                    id={selectId}
                    busy={working}
                    className="review-select"
                    aria-invalid={unchosen ? true : undefined}
                    aria-describedby={unchosen ? `${selectId}-error` : undefined}
                  >
                    <SelectValue placeholder="Choose a replacement" />
                  </SelectTrigger>
                  <SelectContent className="review-options">
                    {issue.candidates.map((candidate) => (
                      <SelectItem key={candidate.id} value={candidate.id}>
                        {candidateLabel(candidate)}
                        {candidate.id === suggested ? ' · Suggested' : ''}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {unchosen ? (
                  <p id={`${selectId}-error`} role="alert" className="form-error basis-full">
                    Choose a replacement first.
                  </p>
                ) : null}
                <Button
                  size="sm"
                  variant="secondary"
                  busy={working}
                  pending={busy === `repair:${issue.id}`}
                  onClick={() => {
                    if (choice) return handlers.onRepair(issue, choice)
                    setUnchosen(true)
                    // The list that needs a choice takes focus, where the reason is read with it.
                    document.getElementById(selectId)?.focus()
                  }}
                >
                  {busy === `repair:${issue.id}` ? 'Replacing…' : 'Replace track'}
                  <For title={known?.title} />
                </Button>
              </>
            ) : (
              <p className="track-meta basis-full">
                No other recording was found on <span translate="no">{providerName(service)}</span>.
                Select Search to look by another name, or Stop listing this.
              </p>
            )
          ) : known ? (
            <Button
              size="sm"
              variant="secondary"
              busy={working}
              pending={busy === `find:${issue.id}`}
              onClick={() => void outcome.show(handlers.onFind(issue), true)}
            >
              {busy === `find:${issue.id}` ? 'Searching…' : 'Find a replacement'}
              <For title={known.title} />
            </Button>
          ) : (
            <p className="track-meta basis-full">
              Its title is not known. Select Search to find the recording that belongs here, or Stop
              listing this.
            </p>
          )}
          {/* Stops the track being listed here. The playlists are not changed. */}
          <Button
            size="sm"
            variant="ghost"
            busy={working}
            pending={busy === `keep:${issue.id}`}
            onClick={() => handlers.onKeep(issue)}
          >
            {busy === `keep:${issue.id}` ? 'Saving…' : 'Stop listing this'}
            <For title={known?.title} />
          </Button>
          {issue.searched || !known ? (
            <RowSearch
              title={known?.title}
              service={providerName(service)}
              busy={working}
              // The first search of a track has its own button, which shows the same progress.
              pending={busy === `find:${issue.id}`}
              onSearch={(query) => void outcome.show(handlers.onFind(issue, query))}
              onEdit={outcome.clear}
            />
          ) : null}
        </div>
        {outcome.line}
        <RowFailure text={error} />
      </div>
    </li>
  )
}

/** How many decisions each list holds, for the links at the top of the page. */
export const ISSUE_TITLES = Object.fromEntries(
  ISSUE_GROUPS.map((group) => [group.kind, group.title]),
) as Record<Issue['kind'], string>

/** The groups of the list, by the name each section carries, in the order they are on the page. */
const GROUP_ORDER = ['add', 'remove', ...ISSUE_GROUPS.map((group) => group.kind as string)]

/*
 * The changes a check proposed and the problems it found, each kind as its
 * own list. Every row puts its decision in the same place with the same two
 * buttons: the action first, then the way to leave the track as it is.
 */
/** How many rows a group has: a number beside its heading, and said as "3 tracks". */
function GroupCount({ count }: { count: number }) {
  return (
    <>
      <span className="tab-count" aria-hidden="true">
        {count}
      </span>
      <span className="sr-only">, {formatCount(count, 'track')}</span>
    </>
  )
}

interface Failure {
  text: string
  key: string
}
/**
 * The reason shown under the button at the bottom of the changes: what Check
 * now there failed with, or else why the changes were not all applied, whoever
 * started that. While Apply waits for its answer the last reason stays.
 */
export function barFailure(plan: Plan | undefined, error: Failure | null, busy: string): string {
  if (error?.key === 'check') return error.text
  if (plan?.state === 'failed' && plan.error && busy !== 'apply') return plan.error
  if (plan?.state === 'applying' && plan.lost)
    return 'It is not known whether the changes were applied. The web UI cannot be reached.'
  return error?.key === 'apply' ? error.text : ''
}

/** Where a row is: its name, its group and its place in that group. */
interface Place {
  key: string
  group: string
  index: number
}
const placeOf = (control: Element | null): Place | null => {
  const row = control?.closest<HTMLElement>('[data-row]')
  const group = row?.closest<HTMLElement>('[data-group]')
  return row && group
    ? {
        key: row.dataset.row || '',
        group: group.dataset.group || '',
        index: [...group.querySelectorAll('[data-row]')].indexOf(row),
      }
    : null
}

/** In the bar: when it leaves the list with focus inside it, focus goes to the list's heading. */
function WhenGone({ focus }: { focus: React.RefObject<HTMLElement | null> }) {
  const mark = React.useRef<HTMLSpanElement>(null)
  React.useLayoutEffect(() => {
    const bar = mark.current?.parentElement
    return () => {
      if (!bar?.contains(document.activeElement)) return
      requestAnimationFrame(() => {
        const heading = focus.current
        if (!heading?.isConnected) return
        if (document.activeElement && document.activeElement !== document.body) return
        heading.focus({ preventScroll: true })
        heading.scrollIntoView({ block: 'nearest' })
      })
    }
  }, [focus])
  return <span ref={mark} hidden />
}

export function Review({
  plan,
  pair,
  error,
  attempt,
  busy,
  elsewhere,
  reconnect,
  land,
  handlers,
}: {
  plan: Plan
  pair: Pair
  /**
   * Where focus goes when the running action ends, when not to the next row.
   * `removals`: after a replacement whose old track is listed here for the
   * person to remove, so that the track to remove is what they are taken to.
   * `note`: the page gives focus to what the action reported, above this
   * section, so nothing is focused here.
   */
  land?: 'removals' | 'note'
  /** The services to reconnect before anything can be checked or applied. Empty when both are connected. */
  reconnect: string
  /** What the last action here failed with, and the name of that action. */
  error: Failure | null
  /** Tells a failure from the one before it with the same words. */
  attempt: number
  /** The action running on this page, if any. Row actions are named `kind:row`. */
  busy: string
  /** A check that this page did not start is running. */
  elsewhere: boolean
  handlers: ReviewHandlers
}) {
  const destination = providerName(otherProvider(pair.source))
  const issues = plan.issues || []
  const source = providerName(pair.source)
  const changes = plan.additions.length + plan.removals.length
  const undecided = plan.additions.filter((match) => !additionReady(match)).length
  // Read again every minute, so changes that pass 30 minutes while the page is open stop being offered.
  const now = useNow()
  const fresh = now - Date.parse(plan.createdAt) <= PLAN_MAX_AGE_MS
  // The following service cannot remove tracks, so the person removes them there.
  const byHand = removalsByHand(plan)
  const ready = !reconnect
  const applying = readyToApply(plan)
  const applicable = ready && fresh && !undecided && applying.additions + applying.removals > 0
  // What the button would write, as a sentence, for when nothing holds it back.
  const readyParts = [
    applying.additions ? formatCount(applying.additions, 'addition') : '',
    applying.removals ? formatCount(applying.removals, 'removal') : '',
  ].filter(Boolean)
  const readyNote = applicable
    ? `${readyParts.join(' and ')} ${applying.additions + applying.removals === 1 ? 'is' : 'are'} ready.`
    : ''
  const working = Boolean(busy)
  // Whether the list has, or had since the page opened, a track to decide on.
  // It stays set, so the line about decisions does not leave with the last one.
  const [decidable, setDecidable] = React.useState(false)
  if (!decidable && (plan.additions.length > 0 || issues.length > 0)) setDecidable(true)
  // After an apply that failed, the saved changes no longer match the
  // playlists. Nothing in the list can be acted on until a new check.
  const stale = plan.state !== 'pending'
  // An apply is running, started here or by an hourly check. Nothing can be
  // checked or decided until it ends; the page reads the result by itself.
  // The new state can be read a moment before the page has the answer itself.
  const lost = plan.state === 'applying' && Boolean(plan.lost)
  const inProgress = (plan.state === 'applying' && !lost) || (stale && busy === 'apply')
  // The server refuses to apply changes older than this, so Apply is not
  // offered for them. The rows stay usable.
  const aged = !stale && !fresh
  // What the rows see as "something is running": their controls are held.
  const rowBusy = busy || (stale ? 'stale' : elsewhere ? 'elsewhere' : '')
  // Nothing can be applied until both playlists are read again, so the button
  // at the bottom starts that check and Apply is not offered. While changes are
  // being applied it goes on saying so.
  const recheck = ready && !inProgress && (stale || aged || (byHand && !applying.additions))
  const hasBar = changes > 0 || recheck || inProgress
  const limited = unsearched(plan)
  const barError = hasBar ? barFailure(plan, error, busy) : ''
  const recheckNote = inProgress
    ? 'These changes are being applied now. The list updates when it is done.'
    : lost
      ? 'This page shows how it ended once the web UI answers.'
      : stale
        ? barError && error?.key !== 'check'
          ? // Said by the server before it writes anything.
            plan.error?.startsWith('A playlist has changed')
            ? 'The changes were not applied.'
            : 'Not every change was applied.'
          : 'These changes are out of date. Select Check now to see what is left.'
        : aged
          ? 'These changes are more than 30 minutes old. Select Check now before applying.'
          : ''
  // Whether the bar at the bottom reads "Remove the listed tracks in …, then select Check now."
  const removeOnBar = ready && !recheckNote && undecided === 0 && byHand && !applying.additions
  // Problems do not hold Apply back. Undecided additions do.
  const later = issues.length
  // An action can remove the control that was used, or its whole row, taking
  // keyboard focus with it. Focus then goes to the next control in the same
  // row, or to the row that took its place, and only failing those to the
  // heading of this section.
  const root = React.useRef<HTMLElement>(null)
  const heading = React.useRef<HTMLHeadingElement>(null)
  const removeHeading = React.useRef<HTMLHeadingElement>(null)
  // What an action on a row failed with is said in that row, under its
  // buttons, and what Apply or Check now failed with in the bar that holds them.
  // Focus stays on the control and the page is not scrolled. Only a failure
  // whose control is gone is said at the top of this section.
  const additions = additionRows(plan.additions)
  const failedAddition = error?.key.match(ADDITION_ACTION)?.[1]
  const failedIssue = error?.key.match(PROBLEM_ACTION)?.[1]
  const atRow =
    (failedAddition !== undefined && additions.includes(failedAddition)) ||
    issues.some((issue) => issue.id === failedIssue)
  const topError = error && !atRow && !barError ? error.text : ''
  // The row an action was taken on: its name, its group and its place in that group.
  const acted = React.useRef<Place | null>(null)
  // The control here that has focus, and its row. An update can take the row
  // away with no action running: one whose answer was lost, or one made on
  // another page.
  const focusedAt = React.useRef<{ control: Element; place: Place | null } | null>(null)
  const wasBusy = React.useRef(false)
  React.useEffect(() => {
    const section = root.current
    if (!section) return
    const rows = () => [...section.querySelectorAll<HTMLElement>('[data-row]')]
    if (busy) {
      // Noted once, as the action starts. The list is read again while the
      // action is still running, and by then the control may be gone.
      if (!wasBusy.current) {
        acted.current = placeOf(document.activeElement)
      }
      wasBusy.current = true
      return
    }
    // As an action ends, or when an update took away the row that had focus.
    // The list is also read again every few seconds, and that alone must not
    // move focus or scroll the page.
    const held = focusedAt.current
    const taken = held && !held.control.isConnected ? held.place : null
    if (held?.control.isConnected) held.place = placeOf(held.control)
    if (!wasBusy.current && !taken) return
    const ended = wasBusy.current
    wasBusy.current = false
    const last = acted.current ?? taken
    acted.current = null
    if (taken) focusedAt.current = null
    // The old track of a replacement is now listed for the person to remove.
    // Focus goes to that list, not to whichever row moved up, and the page
    // scrolls no further than needed to show it. The note above this section
    // is announced by its own status region.
    if (ended && land === 'removals' && removeHeading.current) {
      removeHeading.current.focus({ preventScroll: true })
      removeHeading.current.scrollIntoView({ block: 'nearest' })
      return
    }
    // The page gives focus to the note, which alone names the track to remove.
    if (ended && land === 'note') return
    // Focus is moved only if the action took it away from a row here. The
    // page is scrolled only as far as the focused control needs to be clear
    // of the top bar and the tab bar; when it already is, not at all.
    const focused = document.activeElement
    if (last && (!focused || focused === document.body)) {
      const groups = [...section.querySelectorAll<HTMLElement>('[data-group]')]
      const group = groups.find((item) => item.dataset.group === last.group)
      const list = group ? [...group.querySelectorAll<HTMLElement>('[data-row]')] : []
      // The row itself, or the row that took its place in the same group: its
      // first control. After the last row of the group, the row before it:
      // its last control, which is the one nearest to where the removed row was.
      const row = rows().find((item) => item.dataset.row === last.key) || list[last.index]
      const controls = [
        ...((row || list[list.length - 1])?.querySelectorAll<HTMLElement>(
          'button, [role="combobox"]',
        ) || []),
      ]
      // The group went with its last row. Focus goes to what is now nearest
      // on the page: the heading of the first group left after it, with no
      // group in between skipped. With no group after it, the last control
      // of the group before it, or that group's heading when it has none.
      const place = GROUP_ORDER.indexOf(last.group)
      const placed = groups.map((item) => ({
        item,
        at: GROUP_ORDER.indexOf(item.dataset.group || ''),
      }))
      const after = placed.find(({ at }) => at > place)?.item
      const before = placed.filter(({ at }) => at < place).pop()?.item
      const beforeControls = [
        ...(before?.querySelectorAll<HTMLElement>(
          '[data-row] button, [data-row] [role="combobox"]',
        ) || []),
      ]
      const next =
        (row ? controls[0] : controls[controls.length - 1]) ||
        after?.querySelector<HTMLElement>('.review-heading') ||
        beforeControls[beforeControls.length - 1] ||
        before?.querySelector<HTMLElement>('.review-heading') ||
        heading.current
      next?.focus({ preventScroll: true })
      next?.scrollIntoView({ block: 'nearest' })
    }
    if (!ended) return
    // What failed is under the buttons of its row, which can be just below what is in view.
    section.querySelector('[data-row-error]')?.scrollIntoView({ block: 'nearest' })
    // What the button at the bottom failed with is under it, which does not move. When
    // the tab bar or the edge of the window covers it, the page is scrolled by
    // as much as shows it, and by no more than leaves the button under the top bar.
    const applyError = section.querySelector('[data-bar-error]')
    const applyButton = applyError?.parentElement?.querySelector('button')
    if (applyError && applyButton) {
      const tabs = [...document.querySelectorAll('nav')]
        .map((nav) => nav.getBoundingClientRect())
        .find((nav) => nav.height > 0 && nav.top > window.innerHeight / 2)
      const floor = (tabs ? tabs.top : window.innerHeight) - 8
      const ceiling = (document.querySelector('header')?.getBoundingClientRect().bottom ?? 0) + 8
      const by = Math.min(
        applyError.getBoundingClientRect().bottom - floor,
        applyButton.getBoundingClientRect().top - ceiling,
      )
      if (by > 0) window.scrollBy({ top: Math.ceil(by), behavior: 'instant' })
    }
  }, [busy, plan, land])
  // This section can leave the page while focus is on its button. After an
  // apply that ran elsewhere focus goes to the track list, which takes its
  // place. A check that failed clears the changes: the reason is then under the
  // playlist's name, so the page goes there, to the Check now beside it.
  React.useLayoutEffect(() => {
    const section = root.current
    return () => {
      if (!section?.contains(document.activeElement)) return
      requestAnimationFrame(() => {
        if (document.activeElement && document.activeElement !== document.body) return
        const reason = document.getElementById('sync-error')
        const tracks = document.getElementById('tracks-title')
        const next = reason ? document.getElementById('check-now') : tracks
        next?.focus({ preventScroll: true })
        ;(reason ?? tracks)?.scrollIntoView({ block: reason ? 'center' : 'nearest' })
      })
    }
  }, [])
  return (
    <section
      ref={root}
      aria-labelledby="decisions-title"
      className="scroll-mt-20"
      id="decisions"
      onFocus={(event) => {
        // The open list of recordings is drawn elsewhere in the page and has no
        // row. The row it was opened from stays noted.
        if (!root.current?.contains(event.target)) return
        focusedAt.current = { control: event.target, place: placeOf(event.target) }
      }}
      onBlur={(event) => {
        const next = event.relatedTarget
        if (next && !root.current?.contains(next) && next.closest('[role="listbox"]')) return
        focusedAt.current = null
      }}
    >
      <div className="section-bar">
        <div>
          <h2 id="decisions-title" ref={heading} tabIndex={-1} className="section-title">
            Changes and decisions
          </h2>
          <p className="section-note mt-1">
            Tracks are copied from <span translate="no">{source}</span> to{' '}
            <span translate="no">{destination}</span>. <span translate="no">{source}</span> is not
            changed.
          </p>
          {/* Here from the start, so nothing moves when a decision is made. */}
          {decidable ? (
            <p className="section-note mt-1">
              Keep this recording, Never add and Stop listing this are remembered. To be asked
              again, forget them all in Sync options.
            </p>
          ) : null}
        </div>
      </div>
      {/* Always here, so what a check reports about itself is announced when it appears. What an action did is said above this section. */}
      <div role="status" className="mb-4 space-y-2 empty:hidden">
        {/* Said in its own words under the removals when the person makes them by hand. */}
        {plan.blocked && !byHand ? <p className="inline-note">{plan.blocked}</p> : null}
        {plan.removalsHeld ? (
          <p className="inline-note">
            No removals are listed. An unavailable track on <span translate="no">{source}</span>{' '}
            could not be identified, so a track on <span translate="no">{destination}</span> may
            still belong to it.
          </p>
        ) : null}
        {plan.emptied && plan.additions.length > 0 ? (
          <p className="inline-note">
            This playlist had tracks on <span translate="no">{destination}</span> at an earlier
            check and is empty now.{pair.auto ? ' Nothing is added automatically.' : ''} If you did
            not empty it, look at it there before you apply: its tracks could be added twice.
          </p>
        ) : null}
        {plan.sourceEmptied && plan.removals.some((track) => !track.replaced) ? (
          <p className="inline-note">
            This playlist had tracks on <span translate="no">{source}</span> at an earlier check and
            is empty now. If you did not empty it, look at it there before you remove anything, then
            select Check now.
          </p>
        ) : null}
        {plan.verifierError ? (
          <p className="inline-note">
            The decision model was not used for this check, so only the built-in checks ran.{' '}
            {plan.verifierError}
          </p>
        ) : null}
        {limited ? (
          <p className="inline-note">
            {formatCount(limited, 'track')} could not be searched for: today’s search allowance on{' '}
            <span translate="no">{destination}</span> is used up. It resets at midnight Pacific
            time, and the next check after that searches for {limited === 1 ? 'it' : 'them'}.
          </p>
        ) : null}
      </div>
      {/* What just failed comes first; an older stored error must not hide it. */}
      {topError ? (
        <p role="alert" className="form-error mb-4">
          {topError}
        </p>
      ) : null}
      {/* Once the changes are no longer offered, the reason is under the playlist name instead. */}
      {plan.error && plan.error !== error?.text && !stale ? (
        <p className="form-error mb-4">{plan.error}</p>
      ) : null}

      <div className="decision-lists">
        {plan.additions.length > 0 ? (
          <section aria-labelledby="add-title" data-group="add">
            <h3 id="add-title" tabIndex={-1} className="review-heading scroll-mt-20">
              {/* One flex item, so the words and the name wrap as one text. */}
              <span>
                Add to <span translate="no">{destination}</span>
              </span>
              <GroupCount count={plan.additions.length} />
            </h3>
            <ul className="group-list">
              {plan.additions.map((match, index) => (
                <Addition
                  key={additions[index]}
                  row={additions[index]}
                  match={match}
                  index={index}
                  service={destination}
                  busy={rowBusy}
                  error={atRow && failedAddition === additions[index] ? error?.text : undefined}
                  handlers={handlers}
                />
              ))}
            </ul>
          </section>
        ) : null}
        {plan.removals.length > 0 ? (
          <section aria-labelledby="remove-title" data-group="remove">
            <h3
              id="remove-title"
              ref={removeHeading}
              tabIndex={-1}
              className="review-heading scroll-mt-20"
            >
              <span>
                {byHand ? 'Remove these yourself in ' : 'Remove from '}
                <span translate="no">{destination}</span>
              </span>
              <GroupCount count={plan.removals.length} />
            </h3>
            <p className="form-help pb-3">
              {byHand ? (
                <>
                  <span translate="no">{destination}</span> does not let apps remove playlist
                  tracks.
                  {/* The bar at the bottom says what to do, unless it has something else to say. */}
                  {removeOnBar ? null : ' Remove them there, then select Check now.'}
                  {/* Only a track that left the other playlist is listed because of the sync mode. */}
                  {plan.removals.some((track) => !track.replaced)
                    ? ' To sync additions only, change this in Sync options.'
                    : null}
                </>
              ) : (
                <>
                  No longer on <span translate="no">{source}</span>. To keep one, add it back there,
                  then select Check now.
                </>
              )}
            </p>
            <ul className="group-list">
              {plan.removals.map((track, index) => (
                <li className="review-row" key={`${track.entryId || track.id}-${index}`}>
                  <div className="review-track">
                    <Artwork src={track.artwork} className="size-10" />
                    <div className="min-w-0">
                      <TrackText track={track} />
                      {/* Where it is: two copies of a song read the same. Why it is listed is said by hand, where rows of both kinds are mixed; otherwise the help above says it, except for a track you replaced. */}
                      {byHand || track.replaced || track.position !== undefined ? (
                        <p className="track-meta mt-1">
                          {track.replaced ? (
                            'Replaced by you'
                          ) : !byHand ? null : (
                            <>
                              No longer on <span translate="no">{source}</span>
                            </>
                          )}
                          {track.position !== undefined ? (
                            <>
                              {byHand || track.replaced ? ' · ' : null}
                              <span translate="no">{destination}</span> playlist,{' '}
                              <span className="whitespace-nowrap">
                                position <span className="tnum">{track.position + 1}</span>
                              </span>
                            </>
                          ) : null}
                        </p>
                      ) : null}
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
        {ISSUE_GROUPS.map((group) => {
          const items = issues.filter((issue) => issue.kind === group.kind)
          if (!items.length) return null
          const sides = [source, destination].filter((_, index) =>
            items.some((issue) => (issue.side === 'source') === (index === 0)),
          )
          return (
            <section
              key={group.kind}
              aria-labelledby={`issues-${group.kind}`}
              data-group={group.kind}
            >
              <h3 id={`issues-${group.kind}`} tabIndex={-1} className="review-heading scroll-mt-20">
                <span>{group.title}</span>
                <GroupCount count={items.length} />
              </h3>
              <p className="form-help pb-3">
                {group.help(
                  sides.join(' and '),
                  sides.length === 1,
                  // Tracks one service lists stay on the other.
                  sides[0] === source ? destination : source,
                )}
              </p>
              <ul className="group-list">
                {items.map((issue) => (
                  <Problem
                    key={issue.id}
                    issue={issue}
                    pair={pair}
                    busy={rowBusy}
                    error={atRow && failedIssue === issue.id ? error?.text : undefined}
                    handlers={handlers}
                  />
                ))}
              </ul>
            </section>
          )
        })}
      </div>

      {/* The bar says it where there is one. Always here, so the words are announced when they appear. */}
      <p role="status" className="sr-only">
        {elsewhere && !hasBar ? 'Both playlists are being checked.' : ''}
      </p>
      {hasBar ? (
        <div
          className="apply-bar"
          aria-busy={barError && (busy === 'apply' || busy === 'check') ? true : undefined}
        >
          <WhenGone focus={heading} />
          {/* The reason Apply is unavailable, next to the button it explains. */}
          <p id="apply-note" role="status" className="track-meta tnum">
            {!ready
              ? `Reconnect ${reconnect} to check or apply.`
              : !inProgress && (elsewhere || busy === 'check')
                ? 'Both playlists are being checked. You can go on when that is finished.'
                : recheckNote
                  ? recheckNote
                  : undecided > 0
                    ? `Decide on the ${undecided === 1 ? 'track' : `${undecided} tracks`} under “Add to ${destination}” before applying.`
                    : byHand
                      ? // With additions to apply, the heading above already says the removals are made by hand.
                        applying.additions
                        ? readyNote
                        : `Remove the listed tracks in ${destination}, then select Check now.`
                      : plan.blocked
                        ? plan.blocked
                        : later > 0
                          ? `${readyNote} ${formatCount(later, 'track')} above can be decided later.`.trim()
                          : readyNote}
          </p>
          {/* One button, so keyboard focus stays on it when Apply becomes Check now. */}
          <Button
            size="field"
            busy={working || elsewhere || inProgress || (!recheck && !applicable)}
            pending={
              inProgress ||
              busy === (recheck ? 'check' : 'apply') ||
              (elsewhere && Boolean(recheck))
            }
            aria-describedby="apply-note"
            onClick={recheck ? handlers.onCheck : handlers.onApply}
          >
            {recheck
              ? busy === 'check' || elsewhere
                ? 'Checking…'
                : 'Check now'
              : inProgress || busy === 'apply'
                ? 'Applying…'
                : applyLabel(plan)}
          </Button>
          {/* What the button failed with, after it, so the button that keeps focus does not move. It stays while the same is tried again. */}
          {barError ? (
            <RowError key={attempt} role="alert" data-bar-error className="mt-0 basis-full">
              {barError}
            </RowError>
          ) : null}
        </div>
      ) : null}
    </section>
  )
}
