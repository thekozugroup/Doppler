'use client'

import * as React from 'react'
import { ArrowRight, Refresh, Spinner, WarningTriangle } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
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
  DialogFooter,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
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
    title: 'Not the original release',
    help: 'Already in a playlist, but flagged as a compilation, remix, live version, cover or re-recording.',
  },
]

interface ReviewHandlers {
  onClose(): void
  onRecheck(): void
  onApply(): void
  onChoose(match: Match, index: number, targetId: string): void
  onAccept(match: Match, index: number): void
  onSkip(match: Match, index: number): void
  onFind(issue: Issue): void
  onKeep(issue: Issue): void
  onRepair(issue: Issue, targetId: string): void
}

/** The track a row action applies to, for screen readers; the visible words stay as they are. */
const For = ({ title }: { title?: string }) => (
  <span className="sr-only">: {title || 'this entry'}</span>
)

function Addition({
  match,
  index,
  busy,
  handlers,
}: {
  match: Match
  index: number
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
      <TrackText track={match.source} />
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
              : 'No matching recording was found. Skip this track, or correct its title on the leading service and select Check now.'}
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
                <SelectContent className="w-(--radix-select-trigger-width) [&_[role=option]]:text-footnote">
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
  const [choice, setChoice] = React.useState('')
  const [unchosen, setUnchosen] = React.useState(false)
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
                  <SelectContent className="w-(--radix-select-trigger-width) [&_[role=option]]:text-footnote">
                    {issue.candidates.map((candidate) => (
                      <SelectItem key={candidate.id} value={candidate.id}>
                        {candidateLabel(candidate)}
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
                Replace the entry yourself in <span translate="no">{providerName(service)}</span>,
                or keep it as it is.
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
              Its title is not known, so a replacement cannot be searched for. Remove the entry
              yourself in <span translate="no">{providerName(service)}</span>, or keep it as it is.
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
        </div>
      </div>
    </li>
  )
}

export function ReviewPanel({
  plan,
  pair,
  error,
  note,
  busy,
  held,
  checkingSelf,
  reconnect,
  handlers,
}: {
  plan: Plan
  pair: Pair
  /** The services to reconnect before anything can be checked or applied. Empty when both are connected. */
  reconnect: string
  error: string
  /** The outcome of the last action taken in this dialog, e.g. a replacement. */
  note: string
  /** The action running that was started in this dialog. */
  busy: string
  /** Something started on the page is running, such as a check of another pair. Actions here wait for it; closing does not. */
  held: boolean
  /** The held action is a check of this same pair. */
  checkingSelf: boolean
  handlers: ReviewHandlers
}) {
  const destination = providerName(otherProvider(pair.source))
  const issues = plan.issues || []
  const changes = plan.additions.length + plan.removals.length
  const undecided = plan.additions.filter((match) => !additionReady(match)).length
  const fresh = Date.now() - Date.parse(plan.createdAt) <= PLAN_MAX_AGE_MS
  const applicable = plan.state === 'pending' && fresh && !plan.blocked && !undecided && changes > 0
  const [tab, setTab] = React.useState(changes || !issues.length ? 'changes' : 'problems')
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
  const rowBusy = busy || (stale ? 'stale' : held ? 'held' : '')
  // An action can remove the control that was used, or its whole row, taking
  // keyboard focus with it. Focus then goes to the next control in the same
  // row, or to the row that took its place, and only failing those to the dialog.
  const body = React.useRef<HTMLDivElement>(null)
  // Where the whole dialog scrolls, what an action reported can be above what
  // is in view. It is brought into view, so the action is seen to have answered.
  const failure = React.useRef<HTMLParagraphElement>(null)
  React.useEffect(() => {
    if (error) failure.current?.scrollIntoView({ block: 'nearest' })
    else if (note || remembered) body.current?.scrollIntoView({ block: 'nearest' })
  }, [error, note, remembered])
  const acted = React.useRef<{ key: string; index: number } | null>(null)
  const wasBusy = React.useRef(false)
  React.useEffect(() => {
    const dialog = body.current?.closest<HTMLElement>('[role="dialog"]')
    if (!dialog) return
    const rows = () => [...dialog.querySelectorAll<HTMLElement>('[data-row]')]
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
    // and that must not move focus or scroll the list.
    if (!wasBusy.current) return
    wasBusy.current = false
    if (dialog.contains(document.activeElement) && document.activeElement !== dialog) return
    const last = acted.current
    acted.current = null
    const list = rows()
    const row = last
      ? list.find((item) => item.dataset.row === last.key) ||
        list[Math.min(last.index, list.length - 1)]
      : undefined
    const control = row?.querySelector<HTMLElement>('button, [role="combobox"]')
    ;(control || dialog).focus()
  }, [busy, plan])
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !working) handlers.onClose()
      }}
    >
      <DialogContent busy={working} className="sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>Review “{pair.name}”</DialogTitle>
          <DialogDescription>
            <span translate="no">{providerName(pair.source)}</span> leads,{' '}
            <span translate="no">{destination}</span> follows. Applying changes writes to{' '}
            <span translate="no">{destination}</span> only.
          </DialogDescription>
        </DialogHeader>
        {/* Always in the dialog, so a note that appears after an action is announced. */}
        <div ref={body} role="status" className="scroll-mt-14 space-y-2 empty:hidden">
          {plan.blocked ? <p className="inline-note">{plan.blocked}</p> : null}
          {plan.removalsHeld ? (
            <p className="inline-note">
              Removals are held back: an unavailable entry on the leading playlist could not be
              identified, so a track on the following playlist may still belong to it.
            </p>
          ) : null}
          {plan.verifierError ? (
            <p className="inline-note">
              The verifier model was not used for this check, so only the built-in rules ran.{' '}
              {plan.verifierError}
            </p>
          ) : null}
          {note ? <p className="inline-note">{note}</p> : null}
          {held ? (
            <p id="review-held" className="inline-note">
              {checkingSelf
                ? 'This pair is being checked. The list updates when the check finishes.'
                : 'Another action is running. You can decide on tracks when it finishes.'}
            </p>
          ) : null}
          {remembered ? (
            <p className="form-help">
              A track you skipped or kept is not offered again. To undo that, open Change options
              for this pair and forget its remembered decisions.
            </p>
          ) : null}
        </div>
        {/* What just failed comes first; an older stored error must not hide it. */}
        {error ? (
          <p ref={failure} role="alert" className="form-error scroll-mt-14">
            {error}
          </p>
        ) : null}
        {plan.error && plan.error !== error ? <p className="form-error">{plan.error}</p> : null}
        <Tabs value={tab} onValueChange={setTab} className="review-body">
          <TabsList aria-label="What to review">
            <TabsTrigger value="changes">
              Changes <span className="tab-count">{changes}</span>
            </TabsTrigger>
            <TabsTrigger value="problems">
              Problems <span className="tab-count">{issues.length}</span>
            </TabsTrigger>
          </TabsList>
          <TabsContent value="changes" className="review-scroll">
            {changes ? null : (
              <p className="review-empty">
                Nothing to add or remove. Both playlists hold the same{' '}
                {formatCount(plan.unchanged, 'track')}.
              </p>
            )}
            {plan.additions.length > 0 ? (
              <section aria-labelledby="add-title">
                <h3 id="add-title" className="review-heading">
                  Add to <span translate="no">{destination}</span>
                  <span className="tab-count">{plan.additions.length}</span>
                </h3>
                <ul>
                  {plan.additions.map((match, index) => (
                    <Addition
                      key={`${match.source.id}-${index}`}
                      match={match}
                      index={index}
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
                <ul>
                  {plan.removals.map((track, index) => (
                    <li className="review-row" key={`${track.id}-${index}`}>
                      <TrackText track={track} />
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
          </TabsContent>
          <TabsContent value="problems" className="review-scroll">
            {issues.length ? null : <p className="review-empty">No problems to decide on.</p>}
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
                  <ul>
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
          </TabsContent>
        </Tabs>
        <DialogFooter>
          {/* The reason Apply is unavailable, next to the button it explains. */}
          <p id="apply-note" className="track-meta mr-auto tnum">
            {!ready
              ? `Close this dialog and reconnect ${reconnect} under Connections to check or apply.`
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
            variant="secondary"
            busy={working || held || !ready}
            pending={busy === 'recheck'}
            aria-describedby={!ready ? 'apply-note' : held ? 'review-held' : undefined}
            onClick={handlers.onRecheck}
          >
            {busy === 'recheck' ? null : <Refresh />}
            {busy === 'recheck' ? 'Checking…' : 'Check now'}
          </Button>
          {changes > 0 ? (
            <Button
              busy={working || held || !applicable || !ready}
              pending={busy === 'apply'}
              aria-describedby={held ? 'apply-note review-held' : 'apply-note'}
              onClick={handlers.onApply}
            >
              {busy === 'apply' ? 'Applying…' : `Apply ${formatCount(changes, 'change')}`}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
