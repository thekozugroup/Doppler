'use client'

import * as React from 'react'
import { ArrowRight, Refresh, WarningTriangle } from '@/components/icons'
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
} from '@/lib/bridge/types'

import { formatCount } from '@/lib/format'
import { TrackText, VerdictNote } from './track'

const candidateLabel = (track: Track) =>
  [track.title, track.artist, releaseLine(track)].filter(Boolean).join(' · ')

const ISSUE_GROUPS: Array<{ kind: Issue['kind']; title: string; help: string }> = [
  {
    kind: 'unavailable',
    title: 'No longer available',
    help: 'The service still lists these entries but can no longer play them. They are not removed from the other playlist.',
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
const For = ({ title }: { title?: string }) => <span className="sr-only">: {title || 'this entry'}</span>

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
  return (
    <li className="review-row">
      <TrackText track={match.source} />
      <div className="review-target">
        {match.target ? (
          <>
            <p className="track-meta flex items-start gap-1.5">
              <ArrowRight className="mt-0.5 size-3.5" aria-label="matched to" />
              <span className="text-foreground">{candidateLabel(match.target)}</span>
            </p>
            <VerdictNote verdict={match.verdict} />
          </>
        ) : (
          <p className="verdict verdict-suspect">
            <WarningTriangle />
            {match.candidates.length
              ? 'Several recordings fit. Choose the right one.'
              : 'No matching recording was found. Skip this track, or fix its title on the leading service and check again.'}
          </p>
        )}
        <div className="review-actions">
          {match.candidates.length > (match.target ? 1 : 0) && (
            <>
            <label htmlFor={selectId} className="review-label">
              {match.target ? 'Other recordings' : 'Recordings found'}
              <For title={match.source.title} />
            </label>
            <Select
              value={match.target?.id || ''}
              onValueChange={(target) => {
                if (!working) handlers.onChoose(match, index, target)
              }}
            >
              <SelectTrigger id={selectId} className="w-full basis-full text-footnote">
                <SelectValue placeholder="Choose a recording" />
              </SelectTrigger>
              <SelectContent>
                {match.candidates.map((candidate) => (
                  <SelectItem key={candidate.id} value={candidate.id}>
                    {candidateLabel(candidate)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            </>
          )}
          {suspect && (
            <Button
              size="sm"
              variant="secondary"
              busy={working}
              pending={busy === `accept:${index}`}
              onClick={() => handlers.onAccept(match, index)}
            >
              Keep this recording
              <For title={match.source.title} />
            </Button>
          )}
          <Button
            size="sm"
            variant="ghost"
            busy={working}
            pending={busy === `skip:${index}`}
            onClick={() => handlers.onSkip(match, index)}
          >
            Skip track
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
  const selectId = React.useId()
  const service = issue.side === 'source' ? pair.source : otherProvider(pair.source)
  const known = issue.was || issue.now
  return (
    <li className="review-row">
      <div className="min-w-0">
        <TrackText
          track={issue.kind === 'changed' ? issue.now : known}
          fallback="Unknown entry. It was already unavailable at the first check."
        />
        <p className="track-meta mt-1">
          <span translate="no">{providerName(service)}</span> playlist, position{' '}
          <span className="tnum">{issue.position + 1}</span>
          {issue.kind === 'changed' && issue.was && (
            <>
              {' '}
              · was {candidateLabel(issue.was)}
            </>
          )}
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
                    className="w-full basis-full text-footnote"
                    aria-invalid={unchosen ? true : undefined}
                    aria-describedby={unchosen ? `${selectId}-error` : undefined}
                  >
                    <SelectValue placeholder="Choose a replacement" />
                  </SelectTrigger>
                  <SelectContent>
                    {issue.candidates.map((candidate) => (
                      <SelectItem key={candidate.id} value={candidate.id}>
                        {candidateLabel(candidate)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {unchosen && (
                  <p id={`${selectId}-error`} role="alert" className="form-error basis-full">
                    Choose a replacement first.
                  </p>
                )}
                <Button
                  size="sm"
                  variant="secondary"
                  busy={working}
                  pending={busy === `repair:${issue.id}`}
                  onClick={() => (choice ? handlers.onRepair(issue, choice) : setUnchosen(true))}
                >
                  Replace entry
                  <For title={known?.title} />
                </Button>
              </>
            ) : (
              <p className="track-meta">
                No other recording was found on <span translate="no">{providerName(service)}</span>.
              </p>
            )
          ) : (
            known && (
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
            )
          )}
          {issue.kind !== 'unavailable' && (
            <Button
              size="sm"
              variant="ghost"
              busy={working}
              pending={busy === `keep:${issue.id}`}
              onClick={() => handlers.onKeep(issue)}
            >
              Keep as it is
              <For title={known?.title} />
            </Button>
          )}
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
  handlers,
}: {
  plan: Plan
  pair: Pair
  error: string
  /** The outcome of the last action taken in this dialog, e.g. a replacement. */
  note: string
  busy: string
  handlers: ReviewHandlers
}) {
  const destination = providerName(otherProvider(pair.source))
  const issues = plan.issues || []
  const changes = plan.additions.length + plan.removals.length
  const undecided = plan.additions.filter((match) => !additionReady(match)).length
  const applicable = plan.state === 'pending' && !plan.blocked && !undecided && changes > 0
  const [tab, setTab] = React.useState(changes || !issues.length ? 'changes' : 'problems')
  const working = Boolean(busy)
  // A row that was acted on can leave the list, taking keyboard focus with
  // it. Focus then goes to the dialog, not to the page behind it.
  const body = React.useRef<HTMLDivElement>(null)
  React.useEffect(() => {
    if (busy) return
    const dialog = body.current?.closest<HTMLElement>('[role="dialog"]')
    if (dialog && !dialog.contains(document.activeElement)) dialog.focus()
  }, [busy, plan])
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !working) handlers.onClose()
      }}
    >
      <DialogContent className="flex flex-col sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>Review “{pair.name}”</DialogTitle>
          <DialogDescription>
            <span translate="no">{providerName(pair.source)}</span> leads,{' '}
            <span translate="no">{destination}</span> follows. Applying changes writes to{' '}
            <span translate="no">{destination}</span> only.
          </DialogDescription>
        </DialogHeader>
        <div ref={body} className="space-y-2 empty:hidden">
          {plan.blocked && (
            <p className="inline-note" role="status">
              {plan.blocked}
            </p>
          )}
          {plan.removalsHeld && (
            <p className="inline-note" role="status">
              Removals are held back: an unavailable entry on the leading playlist could not be
              identified, so a track on the following playlist may still belong to it.
            </p>
          )}
          {plan.verifierError && (
            <p className="inline-note" role="status">
              The verifier model was not used for this check, so only the built-in rules ran.{' '}
              {plan.verifierError}
            </p>
          )}
          {note && (
            <p className="inline-note" role="status">
              {note}
            </p>
          )}
          {(plan.error || error) && (
            <p role="alert" className="form-error">
              {plan.error || error}
            </p>
          )}
        </div>
        <Tabs value={tab} onValueChange={setTab} className="review-body">
          <TabsList>
            <TabsTrigger value="changes">
              Changes <span className="tab-count">{changes}</span>
            </TabsTrigger>
            <TabsTrigger value="problems">
              Problems <span className="tab-count">{issues.length}</span>
            </TabsTrigger>
          </TabsList>
          <TabsContent value="changes" className="review-scroll">
            {!changes && (
              <p className="review-empty">
                Nothing to add or remove. Both playlists hold the same {formatCount(plan.unchanged, 'track')}.
              </p>
            )}
            {plan.additions.length > 0 && (
              <p className="form-help pb-1">
                A skipped track is not offered again. To undo that, open Change options for this
                pair and turn on Forget remembered decisions.
              </p>
            )}
            {plan.additions.length > 0 && (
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
                      busy={busy}
                      handlers={handlers}
                    />
                  ))}
                </ul>
              </section>
            )}
            {plan.removals.length > 0 && (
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
            )}
          </TabsContent>
          <TabsContent value="problems" className="review-scroll">
            {!issues.length && (
              <p className="review-empty">
                No problems found. Every entry is available
                {pair.eraCheck === false ? '.' : ' and passes the original-release check.'}
              </p>
            )}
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
                      <Problem key={issue.id} issue={issue} pair={pair} busy={busy} handlers={handlers} />
                    ))}
                  </ul>
                </section>
              )
            })}
          </TabsContent>
        </Tabs>
        <div className="review-footer">
          {/* The reason Apply is unavailable, next to the button it explains. */}
          <p id="apply-note" className="track-meta mr-auto tnum">
            {undecided > 0
              ? `Decide on ${formatCount(undecided, 'track')} before applying.`
              : plan.blocked
                ? 'Changes cannot be applied yet. The note above says why.'
                : changes
                  ? `${formatCount(plan.unchanged, 'track')} already the same on both.`
                  : 'Nothing to add or remove.'}
          </p>
          <Button variant="secondary" busy={working} pending={busy === 'recheck'} onClick={handlers.onRecheck}>
            {busy === 'recheck' ? null : <Refresh />}
            {busy === 'recheck' ? 'Checking…' : 'Check now'}
          </Button>
          {changes > 0 && (
            <Button
              busy={working || !applicable}
              pending={busy === 'apply'}
              aria-describedby="apply-note"
              onClick={handlers.onApply}
            >
              {busy === 'apply' ? 'Applying…' : `Apply ${formatCount(changes, 'change')}`}
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
