'use client'

import * as React from 'react'
import { toast } from 'sonner'
import { ArrowRight, Check, MoreHoriz, Plus, Refresh, WarningCircle } from '@/components/icons'
import { PageHeader } from '@/components/page-header'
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
import { actionError, whileRetrying } from '@/lib/api'
import {
  otherProvider,
  providerName,
  type Pair,
  type Plan,
  type Provider,
} from '@/lib/bridge/types'
import { restoreLostFocus } from '@/lib/focus'
import { ERROR_TOAST_MS, notifyError, notifySuccess } from '@/lib/notify'
import { formatCount, formatRelativeInline } from '@/lib/format'
import { applyFailed } from '@/lib/bridge/outcome'
import { nextQueued } from '@/lib/queue'
import { cn } from '@/lib/utils'
import { refreshBridge, useBridge } from '@/hooks/use-bridge'
import { action, changeCount, problemCount } from './api'
import { ComparePanel } from './compare-panel'
import { ConnectionPanel } from './connection-panel'
import { PairForm } from './pair-form'
import { ReviewPanel } from './review-panel'
import { VerifierPanel } from './verifier-panel'

/** Why connecting YouTube Music did not finish, by the code the sign-in callback sends. */
const CONNECTION_ERRORS: Record<string, string> = {
  cancelled: 'Google sign-in was cancelled. YouTube Music is not connected.',
  'no-code': 'Google did not return an authorization code. Try connecting again.',
  expired: 'The Google sign-in took too long and expired. Connect YouTube Music again.',
  failed: 'YouTube Music sign-in did not finish. Try connecting again.',
}

type Panel =
  | { kind: 'connect'; provider: Provider }
  | { kind: 'verifier' }
  | { kind: 'create' }
  | { kind: 'options' | 'review' | 'compare' | 'remove'; pairId: string }

const autoLabel = (pair: Pair) =>
  pair.auto === 'all'
    ? 'applied automatically'
    : pair.auto === 'additions'
      ? 'verified additions applied automatically'
      : 'applied after your review'

/**
 * `value`, except while `hold` is set: then what was shown before it was set.
 * When `hold` ends, the latest value appears.
 */
function useHeldWhile<T>(value: T, hold: boolean): T {
  const [shown, setShown] = React.useState(value)
  React.useEffect(() => {
    if (!hold) setShown(value)
  }, [value, hold])
  return hold ? shown : value
}

function PairRow({
  pair,
  plan,
  ready,
  busy,
  waiting,
  onCheck,
  onOpen,
  onToggle,
}: {
  pair: Pair
  plan?: Plan
  ready: boolean
  busy: string
  /** Created while another action ran; its first check starts when that ends. */
  waiting: boolean
  onCheck(): void
  onOpen(kind: 'options' | 'review' | 'compare' | 'remove'): void
  onToggle(): void
}) {
  const changes = changeCount(plan)
  const problems = problemCount(plan)
  const checking = busy === pair.id
  // One line for how the pair behaves. Anything unusual gets its own line below.
  const behaviour = `${pair.mode === 'mirror' ? 'Additions and removals' : 'Additions only'}, ${autoLabel(pair)}`
  const exceptions = [
    pair.enabled ? null : 'Hourly checks are paused',
    pair.eraCheck === false ? 'original-release check is off' : null,
  ].filter(Boolean) as string[]
  // A check or a pause started from the menu has no button of its own to show it running.
  const running = waiting
    ? 'Waiting for the running action…'
    : checking && (changes || problems)
      ? 'Checking…'
      : busy === `toggle:${pair.id}`
        ? pair.enabled
          ? 'Pausing hourly checks…'
          : 'Resuming hourly checks…'
        : ''
  // Order is information, not a problem: sync does not reorder tracks.
  const outOfOrder = plan?.state === 'pending' ? plan.outOfOrder || 0 : 0
  return (
    <li className="pair-row">
      <div className="min-w-0 flex-1">
        <h3 className="text-callout font-medium wrap-anywhere">{pair.name}</h3>
        <p className="pair-route">
          <span translate="no">{providerName(pair.source)}</span>
          <ArrowRight className="size-3.5" aria-label="to" />
          <span translate="no">{providerName(otherProvider(pair.source))}</span>
          {pair.sourceName !== pair.destinationName ? (
            <span className="truncate">({pair.destinationName})</span>
          ) : null}
        </p>
        <p className="pair-facts tnum">
          {behaviour}
          {pair.checkedAt
            ? applyFailed(pair, plan)
              ? ` · checked ${formatRelativeInline(pair.checkedAt)} · last apply failed`
              : ` · ${pair.error ? 'last check failed' : 'checked'} ${formatRelativeInline(pair.checkedAt)}`
            : ' · not checked yet'}
          {outOfOrder > 0 ? ` · ${formatCount(outOfOrder, 'track')} in a different position` : ''}
        </p>
        {exceptions.length > 0 ? (
          <p className="status status-warn mt-1.5">
            {exceptions.join(' · ').replace(/^./, (first) => first.toUpperCase())}
          </p>
        ) : null}
        {/* Always in the row, so the words are announced when they appear. */}
        <p role="status" className={running ? 'status status-busy mt-1.5' : 'sr-only'}>
          {running}
        </p>
        {pair.error ? (
          <p className="row-error">{pair.error}</p>
        ) : plan?.error && plan.state !== 'pending' ? (
          // Changes that could not be applied are no longer offered for
          // review, so the reason is kept here.
          <p className="row-error">{plan.error}</p>
        ) : null}
      </div>
      <div className="pair-actions">
        {changes || problems ? (
          <Button variant="secondary" onClick={() => onOpen('review')}>
            {changes
              ? `Review ${formatCount(changes, 'change')}`
              : `Review ${formatCount(problems, 'problem')}`}
            <span className="sr-only">: {pair.name}</span>
          </Button>
        ) : (
          <Button
            variant="secondary"
            busy={Boolean(busy) || !ready}
            pending={checking}
            aria-describedby={ready ? undefined : 'reconnect-note'}
            onClick={onCheck}
          >
            {checking ? null : <Refresh />}
            {checking ? 'Checking…' : 'Check now'}
            <span className="sr-only">: {pair.name}</span>
          </Button>
        )}
        {changes > 0 && problems > 0 ? (
          <span className="pair-problems">
            <WarningCircle className="size-3.5" />
            {formatCount(problems, 'problem')}
          </span>
        ) : null}
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              className="-mr-2 ml-auto pointer-coarse:-mr-3.5"
              aria-label={`More actions for ${pair.name}`}
            >
              <MoreHoriz />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {changes > 0 || problems > 0 ? (
              <DropdownMenuItem disabled={Boolean(busy) || !ready} onSelect={onCheck}>
                Check now
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuItem onSelect={() => onOpen('compare')}>
              Compare track order
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => onOpen('options')}>Change options</DropdownMenuItem>
            <DropdownMenuItem disabled={Boolean(busy)} onSelect={onToggle}>
              {pair.enabled ? 'Pause hourly checks' : 'Resume hourly checks'}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem className="text-destructive" onSelect={() => onOpen('remove')}>
              Remove pair
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </li>
  )
}

export function SyncPage() {
  const { snapshot, error: loadError } = useBridge(true)
  // Read out, not shown: the failure is already written on the pair's row.
  const [rowAlert, setRowAlert] = React.useState<{ pairId: string; reason: string } | null>(null)
  const [busy, setBusy] = React.useState('')
  // Whether the running action was started inside Review, not on the page.
  const [busyInReview, setBusyInReview] = React.useState(false)
  // One action at a time: a second one is not started, so it cannot clear the first one's state.
  const running = React.useRef(false)
  // New pairs waiting for the running action to end before their first check.
  const [queue, setQueue] = React.useState<string[]>([])
  const [panel, setPanel] = React.useState<Panel | null>(null)
  // Shown inside the review dialog, where a toast would wait until it closes.
  const [reviewNote, setReviewNote] = React.useState('')
  // What failed inside the review dialog. Shown there, not on the page behind it.
  const [reviewError, setReviewError] = React.useState('')
  // The removal has its own state, so another pair's check does not hold its
  // confirmation open, and its own error is shown in the confirmation.
  const [removing, setRemoving] = React.useState(false)
  const [removeError, setRemoveError] = React.useState('')
  // Read by an action that finishes later, to see what is open by then.
  const panelRef = React.useRef<Panel | null>(null)
  panelRef.current = panel
  /*
   * What an action did is said in a toast, as on Library, so it is seen
   * wherever the page is scrolled. A toast is not shown over a dialog, where
   * it would be neither read out nor about what the dialog shows: it waits
   * until the dialog closes.
   */
  const waiting = React.useRef<(() => void)[]>([])
  const say = (show: () => void) => {
    if (panelRef.current) waiting.current.push(show)
    else show()
  }
  // Error toasts on screen, with when each was raised. One that leaves, by
  // itself or put away by the person, is taken off the list.
  const raised = React.useRef<{ text: string; at: number }[]>([])
  const setNotice = (text: string) => say(() => notifySuccess(text))
  const setError = (text: string) =>
    say(() => {
      const item = { text, at: Date.now() }
      raised.current.push(item)
      notifyError(text, () => {
        raised.current = raised.current.filter((other) => other !== item)
      })
    })
  const holding = panel !== null
  React.useEffect(() => {
    if (!holding) {
      // After the event that closed the dialog has run its course: a toast
      // raised inside an Escape keydown would be put away by that same key.
      const timer = setTimeout(() => {
        for (const show of waiting.current.splice(0)) show()
      }, 0)
      return () => clearTimeout(timer)
    }
    // A dialog that opens takes the screen. Toasts still up are put away, and
    // an error that has not had its time comes back when the dialog closes.
    const unread = raised.current.filter((item) => Date.now() - item.at < ERROR_TOAST_MS)
    raised.current = []
    toast.dismiss()
    for (const item of unread) setError(item.text)
  }, [holding])
  React.useEffect(() => {
    const query = new URLSearchParams(window.location.search)
    // The callback sends a code, never a sentence, so a link cannot put words on this page.
    const failed = query.get('connectionError')
    if (failed) setError(CONNECTION_ERRORS[failed] || CONNECTION_ERRORS.failed)
    else if (query.get('connected')) toast.success('YouTube Music is connected.')
    if (query.size) window.history.replaceState(null, '', '/sync')
  }, [])
  /**
   * Runs one action. `subject` is the pair, for an action started from the
   * list: its failure is reported on the page. Without it the action was
   * taken in the review dialog and reports there.
   */
  const run = async (key: string, fn: () => Promise<void>, what: string, subject?: Pair) => {
    if (running.current) return
    running.current = true
    if (subject) setRowAlert(null)
    setReviewError('')
    setReviewNote('')
    setBusy(key)
    setBusyInReview(!subject)
    let failed = ''
    try {
      await fn()
    } catch (err) {
      failed = actionError(err, what)
      if (!subject) setReviewError(failed)
    } finally {
      const latest = await refreshBridge()
      if (failed && subject) {
        const now = latest?.pairs.find((pair) => pair.id === subject.id)
        // A pair removed while its action ran has nothing left to report on.
        // A failed check is stored on the pair and shown on its row, so the
        // page does not say the same sentence again. Anything else is said in
        // a toast.
        if (latest && !now) setRowAlert(null)
        else if (now?.error === failed) setRowAlert({ pairId: subject.id, reason: failed })
        else setError(`“${subject.name}”: ${failed}`)
      }
      running.current = false
      setBusy('')
    }
  }
  const close = () => {
    setPanel(null)
    setReviewNote('')
    // What a dialog reported is not repeated on the page once it is closed.
    setReviewError('')
    setRemoveError('')
  }
  const pairs = snapshot?.pairs || []
  const plans = snapshot?.plans || []
  const planFor = (id: string) => plans.find((plan) => plan.pairId === id)
  const ready = Boolean(snapshot?.connections.apple && snapshot?.connections.youtube)
  const active =
    panel && 'pairId' in panel ? pairs.find((pair) => pair.id === panel.pairId) : undefined
  const activePlan = active ? planFor(active.id) : undefined
  // The services that are not connected, as they are named in a sentence.
  const missing = (['apple', 'youtube'] as const)
    .filter((provider) => snapshot && !snapshot.connections[provider])
    .map(providerName)
    .join(' and ')
  // The hidden alert only lasts while the row still shows that reason.
  const alertPair = rowAlert ? pairs.find((pair) => pair.id === rowAlert.pairId) : undefined
  const shownAlert = useHeldWhile(
    rowAlert && alertPair?.error === rowAlert.reason
      ? `“${alertPair.name}”: ${rowAlert.reason}`
      : '',
    holding,
  )
  const check = (pair: Pair) =>
    run(
      pair.id,
      async () => {
        const plan = await action<Plan>('preview', { id: pair.id })
        const problems = plan.issues?.length || 0
        if (plan.additions.length + plan.removals.length + problems) {
          // The saved changes are read before Review opens, so it has them to show.
          const latest = await refreshBridge()
          const loaded = latest?.plans.some((item) => item.pairId === pair.id)
          // Review is not opened over another dialog, or before that read
          // has worked. The row offers the review in both cases.
          if (loaded && !panelRef.current) setPanel({ kind: 'review', pairId: pair.id })
          else {
            const changes = plan.additions.length + plan.removals.length
            setNotice(
              `“${pair.name}” has ${changes ? formatCount(changes, 'change') : formatCount(problems, 'problem')} to review.`,
            )
          }
        } else
          setNotice(`“${pair.name}” is the same on both services. Nothing to add, remove or fix.`)
      },
      'The check did not finish.',
      pair,
    )
  // A dialog is about one pair, and Review about its saved changes. If either
  // is gone after a read (removed elsewhere, or a check that failed and left
  // nothing to review), the dialog closes and its error moves to the page.
  const orphaned =
    Boolean(snapshot) &&
    panel !== null &&
    'pairId' in panel &&
    (!active || (panel.kind === 'review' && !activePlan))
  React.useEffect(() => {
    if (!orphaned) return
    if (reviewError) setError(active ? `“${active.name}”: ${reviewError}` : reviewError)
    setPanel(null)
    setReviewNote('')
    setReviewError('')
    setRemoveError('')
  }, [orphaned, reviewError, active])
  const remove = async (pair: Pair) => {
    setRemoveError('')
    setRemoving(true)
    try {
      await action('remove', { id: pair.id })
      // The list is read again first. The row that opened the dialog is then
      // gone, so closing sends focus to the page content.
      await refreshBridge()
      close()
      setRowAlert(null)
      setNotice(`“${pair.name}” removed.`)
    } catch (err) {
      setRemoveError(actionError(err, 'The pair was not removed.'))
    } finally {
      setRemoving(false)
    }
  }
  // When nothing is running, the next waiting pair gets its first check. It
  // waits for a read of the page, so a failed read does not lose it.
  React.useEffect(() => {
    if (busy || running.current || !queue.length || !snapshot) return
    const { next, rest } = nextQueued(queue, new Set(snapshot.pairs.map((pair) => pair.id)))
    setQueue(rest)
    const pair = snapshot.pairs.find((item) => item.id === next)
    if (pair) void check(pair)
    // `check` is a new function on every render; the queue, the page data and `busy` decide when this runs.
  }, [busy, queue, snapshot])
  const toggle = (pair: Pair) =>
    run(
      `toggle:${pair.id}`,
      async () => {
        await action('toggle', { id: pair.id })
        setNotice(`Hourly checks ${pair.enabled ? 'paused' : 'resumed'} for “${pair.name}”.`)
      },
      pair.enabled ? 'Hourly checks were not paused.' : 'Hourly checks were not resumed.',
      pair,
    )
  const saved = (text: string, createdId?: string) => {
    close()
    if (!createdId) setNotice(text)
    void refreshBridge().then((latest) => {
      // Connecting or disconnecting moves the Connections section, and the
      // button that opened the dialog with it.
      restoreLostFocus()
      if (!createdId) return
      const created = latest?.pairs.find((pair) => pair.id === createdId)
      // A new pair shows nothing useful until it has been checked once. One
      // toast says what happens next, once it is known whether the check can start.
      if (created && running.current) {
        setQueue((current) => [...current, created.id])
        setNotice('Pair created. It will be checked when the running action finishes.')
      } else if (created) {
        setNotice('Checking the new pair now.')
        void check(created)
      } else
        setNotice('Pair created. It appears here when the page updates. Then select Check now.')
    })
  }

  const connections = (
    <section aria-labelledby="connections-title">
      <h2 id="connections-title" className="section-title">
        Connections
      </h2>
      {!snapshot ? (
        <Skeleton className="h-[4.5rem]" />
      ) : (
        <ul className="connection-list">
          {(['apple', 'youtube'] as const).map((provider) => {
            const connected = snapshot.connections[provider]
            return (
              <li key={provider} className="connection">
                <div className="min-w-0 flex-1">
                  <p className="text-subhead font-medium" translate="no">
                    {providerName(provider)}
                  </p>
                  <p className={cn('status mt-0.5 flex w-full', connected && 'status-ok')}>
                    {connected ? 'Connected' : 'Not connected'}
                  </p>
                </div>
                <Button
                  variant={connected ? 'ghost' : 'secondary'}
                  size="sm"
                  aria-label={`${connected ? 'Manage' : 'Connect'} ${providerName(provider)}`}
                  onClick={() => setPanel({ kind: 'connect', provider })}
                >
                  {connected ? 'Manage' : 'Connect'}
                </Button>
              </li>
            )
          })}
          <li className="connection">
            <div className="min-w-0 flex-1">
              <p className="text-subhead font-medium">Verifier model</p>
              <p
                className={cn(
                  'status mt-0.5 flex w-full min-w-0',
                  snapshot.ai.enabled && 'status-ok',
                )}
              >
                <span className="truncate" translate="no">
                  {snapshot.ai.enabled ? snapshot.ai.model : 'Off. Built-in rules only'}
                </span>
              </p>
            </div>
            <Button
              variant={snapshot.ai.baseUrl ? 'ghost' : 'secondary'}
              size="sm"
              aria-label={`${snapshot.ai.baseUrl ? 'Manage' : 'Set up'} verifier model`}
              onClick={() => setPanel({ kind: 'verifier' })}
            >
              {snapshot.ai.baseUrl ? 'Manage' : 'Set up'}
            </Button>
          </li>
        </ul>
      )}
    </section>
  )

  // Nothing has loaded and the request failed: say so, with a way to retry.
  if (!snapshot && loadError)
    return (
      <div className="page page-wide">
        <PageHeader title="Playlist sync" />
        <div className="empty-state" role="alert">
          <p className="empty-title">Playlist sync could not be loaded</p>
          <p>{loadError}</p>
          <Button variant="secondary" onClick={() => void refreshBridge().then(restoreLostFocus)}>
            Try again
          </Button>
        </div>
      </div>
    )

  return (
    <div className="page page-wide">
      <PageHeader
        title="Playlist sync"
        lede="Keeps a playlist on Apple Music and a playlist on YouTube Music the same, using original releases only."
      >
        {pairs.length > 0 ? (
          <Button
            busy={!ready}
            aria-describedby={ready ? undefined : 'reconnect-note'}
            onClick={() => setPanel({ kind: 'create' })}
          >
            <Plus />
            Create pair
          </Button>
        ) : null}
      </PageHeader>

      {shownAlert ? (
        <p role="alert" className="sr-only">
          {shownAlert}
        </p>
      ) : null}

      {/* Until both services are connected, connecting them is the work. */}
      {snapshot && !ready ? connections : null}

      <section aria-labelledby="pairs-title">
        <h2 id="pairs-title" className="section-title">
          Playlist pairs
        </h2>
        {!snapshot ? (
          <div aria-busy="true" aria-label="Loading pairs">
            <Skeleton className="h-28" />
          </div>
        ) : !pairs.length ? (
          <div className="empty-state">
            <p className="empty-title">No pairs yet</p>
            <p>
              {ready
                ? 'A pair links a playlist on one service to a playlist on the other. Every hour the two are compared, each track is checked against its original release, and you are shown what would change.'
                : `Connect ${missing} above. Then link a playlist on one service to a playlist on the other.`}
            </p>
            {ready ? (
              <Button onClick={() => setPanel({ kind: 'create' })}>
                <Plus />
                Create pair
              </Button>
            ) : null}
          </div>
        ) : (
          <>
            {/* The pairs stay, marked as possibly out of date, when a later read fails. */}
            {loadError ? (
              <p role="alert" className="row-error mb-3">
                Not updating. {whileRetrying(loadError)}
              </p>
            ) : null}
            {ready ? null : (
              <p id="reconnect-note" className="section-note mb-3">
                Reconnect {missing} above to check pairs or create new ones.
              </p>
            )}
            <ul className="group-list">
              {pairs.map((pair) => (
                <PairRow
                  key={pair.id}
                  pair={pair}
                  plan={planFor(pair.id)}
                  ready={ready}
                  busy={busy}
                  waiting={queue.includes(pair.id)}
                  onCheck={() => void check(pair)}
                  onOpen={(kind) => setPanel({ kind, pairId: pair.id })}
                  onToggle={() => void toggle(pair)}
                />
              ))}
            </ul>
          </>
        )}
      </section>

      {snapshot && snapshot.events.length > 0 ? (
        <section aria-labelledby="recent-title">
          <h2 id="recent-title" className="section-title">
            Recent changes
          </h2>
          <ul className="group-list">
            {snapshot.events.slice(0, 8).map((event) => (
              <li key={event.id} className="event-row wrap-anywhere">
                {event.status === 'success' ? (
                  <Check className="mt-0.5 size-4 text-success" aria-label="Succeeded" />
                ) : (
                  <WarningCircle className="mt-0.5 size-4 text-destructive" aria-label="Failed" />
                )}
                <p className="min-w-0 flex-1">
                  <span className="font-medium">{event.name}</span>
                  <span className="text-muted-foreground"> · {event.message}</span>
                </p>
                <time className="track-meta tnum shrink-0" dateTime={event.at}>
                  {formatRelativeInline(event.at)}
                </time>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {/* Once set up, connections are rarely touched, so they sit below the work. */}
      {!snapshot || ready ? connections : null}

      {panel?.kind === 'create' ? (
        <PairForm
          verifierOn={Boolean(snapshot?.ai.enabled)}
          held={Boolean(busy)}
          onClose={close}
          onSaved={saved}
        />
      ) : null}
      {panel?.kind === 'options' && active ? (
        <PairForm
          pair={active}
          verifierOn={Boolean(snapshot?.ai.enabled)}
          held={Boolean(busy)}
          onClose={close}
          // Saving options discards the changes that were waiting, because
          // they were worked out under the old options. The dialog says so.
          waiting={changeCount(activePlan) + problemCount(activePlan)}
          onSaved={(text) =>
            saved(
              changeCount(activePlan) + problemCount(activePlan) > 0
                ? `${text} The waiting changes were cleared.`
                : text,
            )
          }
        />
      ) : null}
      {panel?.kind === 'connect' && snapshot ? (
        <ConnectionPanel
          provider={panel.provider}
          connected={snapshot.connections[panel.provider]}
          youtubeConfigured={snapshot.youtubeConfigured}
          onClose={close}
          onChanged={saved}
        />
      ) : null}
      {panel?.kind === 'verifier' && snapshot ? (
        <VerifierPanel
          status={snapshot.ai}
          presets={snapshot.presets}
          onClose={close}
          onSaved={(enabled) =>
            saved(
              enabled
                ? 'Verifier model saved. It is used from the next check.'
                : 'Verifier model saved. It is off, so checks use the built-in rules only.',
            )
          }
        />
      ) : null}
      {panel?.kind === 'compare' && active ? (
        <ComparePanel
          pair={active}
          reconnect={missing}
          held={Boolean(busy)}
          checkingSelf={busy === active.id}
          waiting={queue.includes(active.id)}
          onClose={close}
          onCheck={() => {
            close()
            void check(active)
          }}
        />
      ) : null}
      {panel?.kind === 'remove' && active ? (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open && !removing) close()
          }}
        >
          <DialogContent busy={removing}>
            <DialogHeader>
              <DialogTitle>Remove “{active.name}”?</DialogTitle>
              <DialogDescription>
                Hourly checks stop, and the saved changes and remembered decisions for this pair are
                deleted. The playlists on both services, and anything already downloaded, are not
                changed.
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
                  Another action is running. Remove the pair when it finishes.
                </p>
              ) : null}
              <Button variant="secondary" busy={removing} onClick={close}>
                Cancel
              </Button>
              <Button
                variant="destructive"
                pending={removing}
                busy={Boolean(busy)}
                aria-describedby={busy ? 'remove-held' : undefined}
                onClick={() => void remove(active)}
              >
                {removing ? 'Removing…' : 'Remove pair'}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : null}
      {panel?.kind === 'review' && active && activePlan ? (
        <ReviewPanel
          plan={activePlan}
          pair={active}
          error={reviewError}
          note={reviewNote}
          reconnect={missing}
          busy={busyInReview ? busy : ''}
          held={Boolean(busy) && !busyInReview}
          checkingSelf={busy === active.id}
          handlers={{
            onClose: close,
            onRecheck: () =>
              void run(
                'recheck',
                async () => void (await action('preview', { id: active.id })),
                'The check did not finish.',
              ),
            onApply: () =>
              void run(
                'apply',
                async () => {
                  const result = await action<{ added: number; removed: number }>('apply', {
                    id: activePlan.id,
                  })
                  close()
                  setNotice(
                    `“${active.name}”: added ${formatCount(result.added, 'track')}, removed ${formatCount(result.removed, 'track')}.${active.downloadUrl && result.added ? ` The new ${result.added === 1 ? 'track' : 'tracks'} will be downloaded.` : ''}`,
                  )
                },
                'The changes were not applied.',
              ),
            onChoose: (match, index, targetId) =>
              void run(
                `choose:${index}`,
                async () =>
                  void (await action('resolve', {
                    id: activePlan.id,
                    sourceId: match.source.id,
                    targetId,
                    index,
                  })),
                'Your choice was not saved.',
              ),
            onAccept: (match, index) =>
              void run(
                `accept:${index}`,
                async () =>
                  void (await action('accept', {
                    id: activePlan.id,
                    sourceId: match.source.id,
                    index,
                  })),
                'The recording was not kept.',
              ),
            onSkip: (match, index) =>
              void run(
                `skip:${index}`,
                async () =>
                  void (await action('skip', {
                    id: activePlan.id,
                    sourceId: match.source.id,
                    index,
                  })),
                'The track was not skipped.',
              ),
            onFind: (issue) =>
              void run(
                `find:${issue.id}`,
                async () =>
                  void (await action('find-replacements', {
                    id: activePlan.id,
                    issueId: issue.id,
                  })),
                'The search did not finish.',
              ),
            onKeep: (issue) =>
              void run(
                `keep:${issue.id}`,
                async () => void (await action('keep', { id: activePlan.id, issueId: issue.id })),
                'The entry was not kept.',
              ),
            onRepair: (issue, targetId) =>
              void run(
                `repair:${issue.id}`,
                async () => {
                  const result = await action<{ manualRemoval: boolean }>('repair', {
                    id: activePlan.id,
                    issueId: issue.id,
                    targetId,
                  })
                  setReviewNote(
                    result.manualRemoval
                      ? 'Replacement added. Apple Music does not let apps remove playlist tracks, so remove the old entry yourself in Apple Music.'
                      : 'Entry replaced.',
                  )
                },
                'The entry was not replaced.',
              ),
          }}
        />
      ) : null}
    </div>
  )
}
