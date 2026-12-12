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
import { count } from './api'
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

export interface ReviewHandlers {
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

function Addition({
  match,
  index,
  busy,
  handlers,
}: {
  match: Match
  index: number
  busy: boolean
  handlers: ReviewHandlers
}) {
  const suspect = match.verdict?.status === 'suspect' && !match.verdict.accepted
  return (
    <li className="review-row">
      <TrackText track={match.source} />
      <div className="review-target">
        {match.target ? (
          <>
            <p className="track-meta flex items-start gap-1.5">
              <ArrowRight className="mt-0.5 size-3.5 shrink-0" aria-label="matched to" />
              <span className="text-foreground">{candidateLabel(match.target)}</span>
            </p>
            <VerdictNote verdict={match.verdict} />
          </>
        ) : (
          <p className="verdict verdict-suspect">
            <WarningTriangle className="size-3.5 shrink-0" aria-hidden="true" />
            {match.candidates.length
              ? 'Several recordings fit. Choose the right one.'
              : 'No matching recording was found. Skip this track, or fix its title on the leading service and check again.'}
          </p>
        )}
        <div className="review-actions">
          {match.candidates.length > (match.target ? 1 : 0) && (
            <Select
              value={match.target?.id || ''}
              onValueChange={(target) => handlers.onChoose(match, index, target)}
              disabled={busy}
            >
              <SelectTrigger
                className="w-full basis-full text-footnote [&>span]:truncate"
                aria-label={`Recording for ${match.source.title}`}
              >
                <SelectValue placeholder="Choose a recording…" />
              </SelectTrigger>
              <SelectContent>
                {match.candidates.map((candidate) => (
                  <SelectItem key={candidate.id} value={candidate.id}>
                    {candidateLabel(candidate)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          {suspect && (
            <Button size="sm" variant="secondary" disabled={busy} onClick={() => handlers.onAccept(match, index)}>
              Keep this recording
            </Button>
          )}
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            aria-label={`Skip ${match.source.title}`}
            onClick={() => handlers.onSkip(match, index)}
          >
            Skip track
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
  busy: boolean
  handlers: ReviewHandlers
}) {
  const [choice, setChoice] = React.useState('')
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
                <Select value={choice} onValueChange={setChoice} disabled={busy}>
                  <SelectTrigger
                    className="w-full basis-full text-footnote [&>span]:truncate"
                    aria-label={`Replacement for ${known?.title || 'this entry'}`}
                  >
                    <SelectValue placeholder="Choose a replacement…" />
                  </SelectTrigger>
                  <SelectContent>
                    {issue.candidates.map((candidate) => (
                      <SelectItem key={candidate.id} value={candidate.id}>
                        {candidateLabel(candidate)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={busy || !choice}
                  onClick={() => handlers.onRepair(issue, choice)}
                >
                  Replace entry
                </Button>
              </>
            ) : (
              <p className="track-meta">
                No other recording was found on <span translate="no">{providerName(service)}</span>.
              </p>
            )
          ) : (
            known && (
              <Button size="sm" variant="secondary" disabled={busy} onClick={() => handlers.onFind(issue)}>
                Find a replacement
              </Button>
            )
          )}
          {issue.kind !== 'unavailable' && (
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => handlers.onKeep(issue)}>
              Keep as it is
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
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !working) handlers.onClose()
      }}
    >
      <DialogContent className="flex max-h-[90dvh] flex-col sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>Review “{pair.name}”</DialogTitle>
          <DialogDescription>
            <span translate="no">{providerName(pair.source)}</span> leads,{' '}
            <span translate="no">{destination}</span> follows. Applying changes writes to{' '}
            <span translate="no">{destination}</span> only.
          </DialogDescription>
        </DialogHeader>
        <div aria-live="polite" className="space-y-2 empty:hidden">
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
        <Tabs value={tab} onValueChange={setTab} className="flex min-h-0 flex-1 flex-col">
          <TabsList className="self-start">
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
                Nothing to add or remove. Both playlists hold the same {count(plan.unchanged, 'track')}.
              </p>
            )}
            {plan.additions.length > 0 && (
              <p className="form-help pb-1">
                A skipped track is not offered again. To undo that, open Change options for this
                pair and clear the remembered decisions.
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
                      busy={working}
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
                      <Problem key={issue.id} issue={issue} pair={pair} busy={working} handlers={handlers} />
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
              ? `Choose a recording for, or skip, ${count(undecided, 'track')} before applying.`
              : plan.blocked
                ? 'Changes cannot be applied yet. The note above says why.'
                : changes
                  ? `${count(plan.unchanged, 'track')} already the same on both.`
                  : 'Nothing to add or remove.'}
          </p>
          <Button variant="secondary" disabled={working} onClick={handlers.onRecheck}>
            {busy === 'recheck' ? <Spinner /> : <Refresh />}
            {busy === 'recheck' ? 'Checking…' : 'Check now'}
          </Button>
          {changes > 0 && (
            <Button
              disabled={working || !applicable}
              aria-describedby="apply-note"
              onClick={handlers.onApply}
            >
              {busy === 'apply' && <Spinner />}
              {busy === 'apply' ? 'Applying…' : `Apply ${count(changes, 'change')}`}
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
