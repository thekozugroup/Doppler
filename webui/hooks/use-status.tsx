'use client'

import * as React from 'react'
import { api, ApiError, type StatusSnapshot, errorMessage } from '@/lib/api'

/*
 * One polling loop for the whole app, however many components read it.
 *
 * The state lives in this module, outside React. The first component to
 * subscribe starts the loop and the last to leave stops it, so the top bar and
 * the library page share one request and one copy of the data: an optimistic
 * change made on one shows on the other. The loop slows down when the tab is
 * hidden and speeds up while something is downloading, which is the only time
 * fresh data matters.
 */

const ACTIVE_MS = 3_000
const IDLE_MS = 15_000
const HIDDEN_MS = 60_000

interface Snapshot {
  data: StatusSnapshot | null
  error: string | null
  /** The request got no answer at all, as opposed to an error answer. */
  unreachable: boolean
  /** True only before the first answer, so skeletons show once. */
  loading: boolean
}

interface StatusState extends Snapshot {
  refresh: () => Promise<void>
  /** `awaiting` is true while the request that makes the change real has not been answered. */
  mutate: (update: (previous: StatusSnapshot) => StatusSnapshot, awaiting?: boolean) => void
}

const INITIAL: Snapshot = { data: null, error: null, unreachable: false, loading: true }
let state: Snapshot = INITIAL
const listeners = new Set<() => void>()
let timer: ReturnType<typeof setTimeout> | undefined

function set(next: Snapshot) {
  state = next
  for (const listener of listeners) listener()
}

/*
 * A change shown before the server confirms it must not be undone by a poll
 * that was already on its way, or that asks while the change is still being
 * made. `epoch` moves on at every such change, and `awaiting` is true until
 * the change is confirmed or taken back.
 */
let epoch = 0
let awaiting = false

/** Reads the status again now. Called after a change made here or on another screen. */
export async function refreshStatus() {
  awaiting = false
  epoch += 1
  await poll()
}

async function poll() {
  const asked = epoch
  const stale = () => awaiting || asked !== epoch
  try {
    const data = await api.status()
    if (stale()) return
    set({ data, error: null, unreachable: false, loading: false })
  } catch (err) {
    if (stale()) return
    set({
      ...state,
      error: errorMessage(err, 'The web UI did not answer.'),
      // Status 0 is how the request helper marks a failed connection.
      unreachable: !(err instanceof ApiError) || err.status === 0,
      loading: false,
    })
  }
}

function mutate(update: (previous: StatusSnapshot) => StatusSnapshot, pending = false) {
  awaiting = pending
  epoch += 1
  if (state.data) set({ ...state, data: update(state.data) })
}

function interval() {
  if (document.hidden) return HIDDEN_MS
  return state.data && state.data.summary.running > 0 ? ACTIVE_MS : IDLE_MS
}

async function tick() {
  clearTimeout(timer)
  await poll()
  if (listeners.size > 0) timer = setTimeout(tick, interval())
}

// Coming back to the tab shows current data at once, not after a full minute
// of the background cadence.
function onVisible() {
  if (!document.hidden) void tick()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  if (listeners.size === 1) {
    document.addEventListener('visibilitychange', onVisible)
    void tick()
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

export function useStatus(): StatusState {
  const snapshot = React.useSyncExternalStore(subscribe, read, readOnServer)
  return { ...snapshot, refresh: refreshStatus, mutate }
}
