'use client'

import * as React from 'react'
import { Artwork } from '@/components/artwork'
import { ArrowRight, Spinner, WarningTriangle } from '@/components/icons'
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
import { formatCount } from '@/lib/format'
import { TrackText, VerdictNote } from './track'

const candidateLabel = (track: Track) =>
  [track.title, track.artist, releaseLine(track)].filter(Boolean).join(' · ')

const ISSUE_GROUPS: Array<{ kind: Issue['kind']; title: string; help: string }> = [
  {
    kind: 'unavailable',
    title: 'No longer available',
    help: 'The service still lists these entries but can no longer play them. They are not removed from the other playlist. Keeping one as it is stops it being listed here.',
  },
  {
    kind: 'changed',
    title: 'Changed by the service',
    help: 'The same playlist entry now points at a different recording than at the last check.',
  },
  {
    kind: 'not-original',
    title: 'Flagged by your rules',
    help: 'Already in a playlist, but against your library rules. Where a recording that follows them was found, it is suggested as the replacement. The rules are in Settings.',
  },
]

export interface ReviewHandlers {
  onApply(): void
  onChoose(match: Match, index: number, targetId: string): void
  onAccept(match: Match, index: number): void
  onSkip(match: Match, index: number): void
  /** With `query`, search for those words; without, for the entry itself. */
  onFind(issue: Issue, query?: string): void
  /** Search again for the recording an addition should use. */
  onSearch(match: Match, index: number, query?: string): void
  onKeep(issue: Issue): void
  onRepair(issue: Issue, targetId: string): void
}

/** The track a row action applies to, for screen readers; the visible words stay as they are. */
const For = ({ title }: { title?: string }) => (
  <span className="sr-only">: {title || 'this entry'}</span>
)

/**
 * A search of the service for one row: closed, a single quiet button; open, a
 * field for a song, artist or album. Searching with the field empty looks
 * for the track itself again, more widely.
 */
function RowSearch({
  label,
  title,
  service,
  busy,
  pending,
  onSearch,
}: {
  label: string
  title?: string
  service: string
  busy: boolean
  pending: boolean
  onSearch(query?: string): void
}) {
  const [open, setOpen] = React.useState(false)
  const [query, setQuery] = React.useState('')
  const id = React.useId()
  if (!open)
    return (
      <Button size="sm" variant="ghost" busy={busy} onClick={() => setOpen(true)}>
        {label}
        <For title={title} />
      </Button>
    )
  return (
    <form
      className="review-search"
      role="search"
      onSubmit={(event) => {
        event.preventDefault()
        onSearch(query.trim() || undefined)
      }}
    >
      <label htmlFor={id} className="review-label">
        Search <span translate="no">{service}</span>
        <For title={title} />
      </label>
      <Input
        id={id}
        value={query}
        autoFocus
        onChange={(event) => setQuery(event.target.value)}
        placeholder="Song, artist or album"
        autoComplete="off"
        maxLength={200}
        aria-describedby={`${id}-help`}
      />
      <Button type="submit" size="sm" variant="secondary" busy={busy} pending={pending}>
        {pending ? 'Searching…' : 'Search'}
      </Button>
      <p id={`${id}-help`} className="form-help basis-full">
        Leave it empty to search for this track again, more widely. What is found is added to the
        list above.
      </p>
    </form>
  )
}

function Addition({
  match,
  index,
  service,
  busy,
  handlers,
}: {
  match: Match
  index: number
  /** The service the recording is added to, which is the one searched. */
  service: string
  /** The action in progress, if any. Row actions are named `kind:row`. */
  busy: string
  handlers: ReviewHandlers
}) {
  const working = Boolean(busy)
  const selectId = React.useId()
  const suspect = match.verdict?.status === 'suspect' && !match.verdict.accepted
  // With more than one recording to pick from, the list shows the chosen one,
  // so it is not written out a second time above it.
  const choosable = match.candidates.length > (match.target ? 1 : 0)
  const choosing = busy === `choose:${index}`
  return (
    <li className="review-row" data-row={`add:${match.source.id}:${index}`}>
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
            {match.candidates.length
              ? 'Several recordings fit. Choose the right one.'
              : match.reason?.startsWith('Not searched')
                ? 'Not searched for yet: today’s search allowance is used up. The next check after it resets searches for it.'
                : 'No matching recording was found. Search for it by another name, or skip this track.'}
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
              pending={busy === `accept:${index}`}
              onClick={() => handlers.onAccept(match, index)}
            >
              {busy === `accept:${index}` ? 'Keeping…' : 'Keep this recording'}
              <For title={match.source.title} />
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="ghost"
            busy={working}
            pending={busy === `skip:${index}`}
            onClick={() => handlers.onSkip(match, index)}
          >
            {busy === `skip:${index}` ? 'Skipping…' : 'Skip track'}
            <For title={match.source.title} />
          </Button>
          <RowSearch
            label="Search for another"
            title={match.source.title}
            service={service}
            busy={working}
            pending={busy === `search:${index}`}
            onSearch={(query) => handlers.onSearch(match, index, query)}
          />
        </div>
      </div>
    </li>
  )
}

function Problem({
  issue,
  pair,
  busy,
  handlers,
}: {
  issue: Issue
  pair: Pair
  busy: string
  handlers: ReviewHandlers
}) {
  // The suggested recording starts out chosen. Nothing is replaced until
  // Replace entry is pressed.
  const [choice, setChoice] = React.useState(issue.suggestedId || '')
  const [unchosen, setUnchosen] = React.useState(false)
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
            fallback="Unknown entry. It was already unavailable at the first check."
          />
          <p className="track-meta mt-1">
            <span translate="no">{providerName(service)}</span> playlist, position{' '}
            <span className="tnum">{issue.position + 1}</span>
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
                  onClick={() => (choice ? handlers.onRepair(issue, choice) : setUnchosen(true))}
                >
                  {busy === `repair:${issue.id}` ? 'Replacing…' : 'Replace entry'}
                  <For title={known?.title} />
                </Button>
              </>
            ) : (
              <p className="track-meta basis-full">
                No other recording was found on <span translate="no">{providerName(service)}</span>.
                Search by another name, or keep the entry as it is.
              </p>
            )
          ) : known ? (
            <Button
              size="sm"
              variant="secondary"
              busy={working}
              pending={busy === `find:${issue.id}`}
              onClick={() => handlers.onFind(issue)}
            >
              {busy === `find:${issue.id}` ? 'Searching…' : 'Find a replacement'}
              <For title={known.title} />
            </Button>
          ) : (
            <p className="track-meta basis-full">
              Its title is not known. Search for the recording that belongs here by name, or keep
              the entry as it is.
            </p>
          )}
          {/* Keeping stops the entry being reported. The playlists are not changed. */}
          <Button
            size="sm"
            variant="ghost"
            busy={working}
            pending={busy === `keep:${issue.id}`}
            onClick={() => handlers.onKeep(issue)}
          >
            {busy === `keep:${issue.id}` ? 'Keeping…' : 'Keep as it is'}
            <For title={known?.title} />
          </Button>
          {issue.searched || !known ? (
            <RowSearch
              label="Search by name"
              title={known?.title}
              service={providerName(service)}
              busy={working}
              // The first search of an entry has its own button, which shows the same progress.
              pending={busy === `find:${issue.id}`}
              onSearch={(query) => handlers.onFind(issue, query)}
            />
          ) : null}
        </div>
      </div>
    </li>
  )
}

/** How many decisions each list holds, for the links at the top of the page. */
export const ISSUE_TITLES = Object.fromEntries(
  ISSUE_GROUPS.map((group) => [group.kind, group.title]),
) as Record<Issue['kind'], string>

/*
 * The changes a check proposed and the problems it found, each kind as its
 * own list. Every row puts its decision in the same place with the same two
 * buttons: the action first, then the way to leave the track as it is.
 */
export function Review({
  plan,
  pair,
  error,
  note,
  busy,
  reconnect,
  handlers,
}: {
  plan: Plan
  pair: Pair
  /** The services to reconnect before anything can be checked or applied. Empty when both are connected. */
  reconnect: string
  /** What the last action here failed with. */
  error: string
  /** The outcome of the last action taken here, e.g. a replacement. */
  note: string
  /** The action running on this page, if any. Row actions are named `kind:row`. */
  busy: string
  handlers: ReviewHandlers
}) {
  const destination = providerName(otherProvider(pair.source))
  const issues = plan.issues || []
  const changes = plan.additions.length + plan.removals.length
  const undecided = plan.additions.filter((match) => !additionReady(match)).length
  const fresh = Date.now() - Date.parse(plan.createdAt) <= PLAN_MAX_AGE_MS
  const applicable = plan.state === 'pending' && fresh && !plan.blocked && !undecided && changes > 0
  const working = Boolean(busy)
  const ready = !reconnect
  // A track skipped or kept is remembered and not offered again. How to undo
  // that is said once such a decision has gone through here, not before, and
  // not when it failed.
  const [remembered, setRemembered] = React.useState(false)
  const deciding = React.useRef<true | null>(null)
  const decide =
    <A extends unknown[]>(handler: (...args: A) => void) =>
    (...args: A) => {
      deciding.current = true
      handler(...args)
    }
  const rowHandlers: ReviewHandlers = {
    ...handlers,
    onSkip: decide(handlers.onSkip),
    onAccept: decide(handlers.onAccept),
    onKeep: decide(handlers.onKeep),
  }
  React.useEffect(() => {
    if (busy || deciding.current === null) return
    // A kept recording stays in the list, so success is the action ending without an error.
    if (!error) setRemembered(true)
    deciding.current = null
  }, [busy, error])
  // After an apply that failed, the saved changes no longer match the
  // playlists. Nothing in the list can be acted on until a new check.
  const stale = plan.state !== 'pending'
  // The server refuses to apply changes older than this, so Apply is not
  // offered for them. The rows stay usable.
  const aged = !stale && !fresh
  // What the rows see as "something is running": their controls are held.
  const rowBusy = busy || (stale ? 'stale' : '')
  // An action can remove the control that was used, or its whole row, taking
  // keyboard focus with it. Focus then goes to the next control in the same
  // row, or to the row that took its place, and only failing those to the
  // heading of this section.
  const root = React.useRef<HTMLElement>(null)
  const heading = React.useRef<HTMLHeadingElement>(null)
  const notes = React.useRef<HTMLDivElement>(null)
  // What an action reported can be above what is in view. It is brought into
  // view, so the action is seen to have answered.
  const failure = React.useRef<HTMLParagraphElement>(null)
  React.useEffect(() => {
    if (error) failure.current?.scrollIntoView({ block: 'nearest' })
    else if (note || remembered) notes.current?.scrollIntoView({ block: 'nearest' })
  }, [error, note, remembered])
  const acted = React.useRef<{ key: string; index: number } | null>(null)
  const wasBusy = React.useRef(false)
  React.useEffect(() => {
    const section = root.current
    if (!section) return
    const rows = () => [...section.querySelectorAll<HTMLElement>('[data-row]')]
    if (busy) {
      // Noted once, as the action starts. The list is read again while the
      // action is still running, and by then the control may be gone.
      if (!wasBusy.current) {
        const row = document.activeElement?.closest<HTMLElement>('[data-row]')
        acted.current = row ? { key: row.dataset.row || '', index: rows().indexOf(row) } : null
      }
      wasBusy.current = true
      return
    }
    // Only as an action ends. The list is also read again every few seconds,
    // and that must not move focus or scroll the page.
    if (!wasBusy.current) return
    wasBusy.current = false
    const last = acted.current
    acted.current = null
    // Focus is moved only if the action took it away from a row here.
    const focused = document.activeElement
    if (!last || (focused && focused !== document.body)) return
    const list = rows()
    const row =
      list.find((item) => item.dataset.row === last.key) ||
      list[Math.min(last.index, list.length - 1)]
    const control = row?.querySelector<HTMLElement>('button, [role="combobox"]')
    ;(control || heading.current)?.focus()
  }, [busy, plan])
  return (
    <section ref={root} aria-labelledby="decisions-title" className="scroll-mt-20" id="decisions">
      <div className="section-bar">
        <div>
          <h2 id="decisions-title" ref={heading} tabIndex={-1} className="section-title">
            Changes and decisions
          </h2>
          <p className="section-note mt-1">
            <span translate="no">{providerName(pair.source)}</span> leads,{' '}
            <span translate="no">{destination}</span> follows. Applying writes to{' '}
            <span translate="no">{destination}</span> only.
          </p>
        </div>
      </div>
      {/* Always here, so a note that appears after an action is announced. */}
      <div ref={notes} role="status" className="mb-4 scroll-mt-20 space-y-2 empty:hidden">
        {plan.blocked ? <p className="inline-note">{plan.blocked}</p> : null}
        {plan.removalsHeld ? (
          <p className="inline-note">
            Removals are held back: an unavailable entry on the leading playlist could not be
            identified, so a track on the following playlist may still belong to it.
          </p>
        ) : null}
        {plan.verifierError ? (
          <p className="inline-note">
            The decision model was not used for this check, so only the built-in checks ran.{' '}
            {plan.verifierError}
          </p>
        ) : null}
        {plan.searchLimited ? (
          <p className="inline-note">
            {formatCount(plan.searchLimited, 'track')} could not be searched for: today’s search
            allowance on <span translate="no">{destination}</span> is used up. It resets at midnight
            Pacific time, and the next check after that searches for{' '}
            {plan.searchLimited === 1 ? 'it' : 'them'}.
          </p>
        ) : null}
        {note ? <p className="inline-note">{note}</p> : null}
        {remembered ? (
          <p className="form-help">
            A track you skipped or kept is not offered again. To undo that, open Sync options and
            forget the remembered decisions.
          </p>
        ) : null}
      </div>
      {/* What just failed comes first; an older stored error must not hide it. */}
      {error ? (
        <p ref={failure} role="alert" className="form-error mb-4 scroll-mt-20">
          {error}
        </p>
      ) : null}
      {plan.error && plan.error !== error ? <p className="form-error mb-4">{plan.error}</p> : null}

      <div className="decision-lists">
        {plan.additions.length > 0 ? (
          <section aria-labelledby="add-title">
            <h3 id="add-title" className="review-heading">
              Add to <span translate="no">{destination}</span>
              <span className="tab-count">{plan.additions.length}</span>
            </h3>
            <ul className="group-list">
              {plan.additions.map((match, index) => (
                <Addition
                  key={`${match.source.id}-${index}`}
                  match={match}
                  index={index}
                  service={destination}
                  busy={rowBusy}
                  handlers={rowHandlers}
                />
              ))}
            </ul>
          </section>
        ) : null}
        {plan.removals.length > 0 ? (
          <section aria-labelledby="remove-title">
            <h3 id="remove-title" className="review-heading">
              Remove from <span translate="no">{destination}</span>
              <span className="tab-count">{plan.removals.length}</span>
            </h3>
            <p className="form-help pb-3">
              No longer on <span translate="no">{providerName(pair.source)}</span>. To keep one, add
              it back there, then select Check now.
            </p>
            <ul className="group-list">
              {plan.removals.map((track, index) => (
                <li className="review-row" key={`${track.id}-${index}`}>
                  <div className="review-track">
                    <Artwork src={track.artwork} className="size-10" />
                    <TrackText track={track} />
                  </div>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
        {ISSUE_GROUPS.map((group) => {
          const items = issues.filter((issue) => issue.kind === group.kind)
          if (!items.length) return null
          return (
            <section key={group.kind} aria-labelledby={`issues-${group.kind}`}>
              <h3 id={`issues-${group.kind}`} className="review-heading">
                {group.title}
                <span className="tab-count">{items.length}</span>
              </h3>
              <p className="form-help pb-3">{group.help}</p>
              <ul className="group-list">
                {items.map((issue) => (
                  <Problem
                    key={issue.id}
                    issue={issue}
                    pair={pair}
                    busy={rowBusy}
                    handlers={rowHandlers}
                  />
                ))}
              </ul>
            </section>
          )
        })}
      </div>

      {changes > 0 ? (
        <div className="apply-bar">
          {/* The reason Apply is unavailable, next to the button it explains. */}
          <p id="apply-note" className="track-meta tnum">
            {!ready
              ? `Reconnect ${reconnect} in Settings to check or apply.`
              : stale
                ? 'These changes are out of date. Select Check now.'
                : aged
                  ? 'These changes are more than 30 minutes old. Select Check now before applying.'
                  : undecided > 0
                    ? `Decide on ${formatCount(undecided, 'track')} before applying.`
                    : plan.blocked
                      ? 'Changes cannot be applied until the listed removals are made in Apple Music.'
                      : `${formatCount(plan.unchanged, 'track')} already the same on both.`}
          </p>
          <Button
            size="field"
            busy={working || !applicable || !ready}
            pending={busy === 'apply'}
            aria-describedby="apply-note"
            onClick={handlers.onApply}
          >
            {busy === 'apply' ? 'Applying…' : `Apply ${formatCount(changes, 'change')}`}
          </Button>
        </div>
      ) : null}
    </section>
  )
}
