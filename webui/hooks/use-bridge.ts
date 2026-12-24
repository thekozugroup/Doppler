'use client'

import * as React from 'react'
import { inOrder } from '@/lib/status'
import { errorMessage } from '@/lib/api'
import { readBridge, type Snapshot } from '@/components/sync/api'
import { attentionCount, buildEntries } from '@/lib/entries'
import type { PlaylistView } from '@/lib/store'

/*
 * One copy of the playlist-sync state and one polling loop, shared by the
 * pages that show it and the marker in the navigation. It follows the same
 * pattern as use-status: the state lives in this module, the first subscriber
 * starts the loop and the last one stops it.
 *
 * With only the navigation subscribed it reads once a minute. While the
 * page that shows the state is open it reads every 15 seconds, and every 3
 * while a check or an apply runs.
 */

const PAGE_MS = 15_000
const BACKGROUND_MS = 60_000
// While a playlist is being checked or changed, so its end is shown soon.
const CHECKING_MS = 3_000

interface BridgeStore {
  snapshot: Snapshot | null
  /** Why the last read failed. Empty after a successful read. */
  error: string
}

const INITIAL: BridgeStore = { snapshot: null, error: '' }
let state = INITIAL
const listeners = new Set<() => void>()
let watchers = 0
let timer: ReturnType<typeof setTimeout> | undefined

function set(next: BridgeStore) {
  state = next
  for (const listener of listeners) listener()
}

// The last answer as text. A read that brings the same answer changes nothing,
// so no subscriber renders again for it.
let lastText = ''

// The last answer as it was, and the changes an apply was sent for.
let answer: Snapshot | null = null
let applyingPlan = ''
// The changes whose end is said by the page that sent them, also after it was left.
let reportedPlan = ''
// The changes whose apply got no answer. What became of them is not known until the next read.
let unansweredPlan = ''

const corrected = (snapshot: Snapshot): Snapshot =>
  applyingPlan
    ? {
        ...snapshot,
        plans: snapshot.plans.map((plan) =>
          plan.id === applyingPlan && plan.state === 'pending'
            ? { ...plan, state: 'applying' as const }
            : plan,
        ),
      }
    : snapshot

let reading: Promise<Snapshot | null> | undefined
// When the last answer came in.
let lastRead = 0
// When the last read ended, with an answer or without one.
let lastTry = 0

// An answer that arrives after a later read's answer is not shown over it.
const reads = inOrder()

async function readNow(): Promise<Snapshot | null> {
  const turn = reads.ask()
  try {
    const snapshot = await readBridge<Snapshot>()
    lastRead = Date.now()
    if (!reads.current(turn)) return state.snapshot
    const text = JSON.stringify(snapshot)
    if (text === lastText && state.snapshot && !state.error) return state.snapshot
    lastText = text
    answer = snapshot
    unansweredPlan = ''
    set({ snapshot: corrected(snapshot), error: '' })
    return snapshot
  } catch (err) {
    if (!reads.current(turn)) return state.snapshot
    // Whether a check still runs is not known now, so it is no longer said.
    // Nor is how an apply goes on, unless this browser still waits for its answer.
    const known = answer && corrected(answer)
    const snapshot = known && {
      ...known,
      checking: undefined,
      plans: applyingPlan
        ? known.plans
        : known.plans.map((plan) =>
            plan.state === 'applying' || (plan.state === 'pending' && plan.id === unansweredPlan)
              ? { ...plan, state: 'applying' as const, lost: true }
              : plan,
          ),
    }
    set({ snapshot, error: errorMessage(err, 'Playlist sync could not be loaded.') })
    return null
  } finally {
    lastTry = Date.now()
  }
}

/** Reads the state now. Resolves to the new snapshot, or null if the read failed. */
export const refreshBridge = () => readNow()

/**
 * Shows at once that this sync is being checked, before a read says so. The
 * page that started the check can be left while it runs.
 */
export function checkStarted(id: string) {
  if (!state.snapshot) return
  // The next answer is taken in whatever it says.
  lastText = ''
  set({ ...state, snapshot: { ...state.snapshot, checking: id } })
  schedule()
}

/** Takes that back when nothing can be read after a check, so the page does not say it still runs. */
export function checkEnded(id: string) {
  if (state.snapshot?.checking !== id) return
  lastText = ''
  set({ ...state, snapshot: { ...state.snapshot, checking: undefined } })
}

/**
 * Shows at once that these changes are being applied, on this page and on the
 * card of the playlist, until `applyEnded`. The engine says it only after it
 * has read both playlists again, so an answer from before that is corrected.
 */
export function applyStarted(planId: string) {
  applyingPlan = reportedPlan = planId
  if (state.snapshot) set({ ...state, snapshot: corrected(state.snapshot) })
  schedule()
}

/** Whether how these changes ended has been said, or will be, by the page that sent them. */
export const applyReported = (planId?: string) => Boolean(planId) && planId === reportedPlan

/** From here on the next read says what became of it, or that nothing is known. */
export function applyEnded(applied: boolean, unanswered = false) {
  unansweredPlan = unanswered ? applyingPlan : ''
  applyingPlan = ''
  if (!applied) reportedPlan = ''
  lastText = ''
}

/**
 * A read made by the loop or by a page that opens. One is on its way at a
 * time: a second call joins it, so two subscribers that mount together, or a
 * tab shown again while the timer's read is out, ask once.
 */
function firstRead() {
  reading ??= readNow().finally(() => {
    reading = undefined
  })
  return reading
}

/** Whether a check or an apply runs, whose end is to be shown soon. */
const changing = () =>
  Boolean(
    state.snapshot?.checking || state.snapshot?.plans.some((plan) => plan.state === 'applying'),
  )

/** Sets the next read: one period after the last read ended, or now if that has passed. */
function schedule() {
  clearTimeout(timer)
  if (listeners.size === 0) return
  const period = watchers === 0 ? BACKGROUND_MS : changing() ? CHECKING_MS : PAGE_MS
  timer = setTimeout(
    async () => {
      // While the tab is hidden the loop stops. onVisible starts it again.
      if (document.hidden) return
      await firstRead()
      schedule()
    },
    Math.max(0, period - (Date.now() - lastTry)),
  )
}

// Nothing is read while the tab is hidden, so coming back to it reads at once
// instead of showing what was true up to a minute ago.
function onVisible() {
  if (document.hidden || listeners.size === 0) return
  clearTimeout(timer)
  void firstRead().then(schedule)
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  if (listeners.size === 1) {
    document.addEventListener('visibilitychange', onVisible)
    void firstRead().then(schedule)
  }
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }
}

const read = () => state
const readOnServer = () => INITIAL

/** `watch` is set by the page that shows the state, to read it more often. */
export function useBridge(watch = false): BridgeStore {
  React.useEffect(() => {
    if (!watch) return
    watchers += 1
    // The navigation has usually read the state already. It is then only read
    // sooner from here on, not a second time now.
    // One read while this page was not shown may be up to a minute old, so
    // an old one is read again.
    if (state.snapshot && Date.now() - lastRead < PAGE_MS) schedule()
    else void firstRead().then(schedule)
    return () => {
      watchers -= 1
      schedule()
    }
  }, [watch])
  return React.useSyncExternalStore(subscribe, read, readOnServer)
}

/** Playlists that need a visit. The same count as the Playlists page shows above its list. */
export const playlistsWaiting = (snapshot: Snapshot | null, playlists: PlaylistView[] = []) =>
  attentionCount(buildEntries(playlists, snapshot?.pairs ?? [], snapshot?.plans ?? []))
