'use client'

import * as React from 'react'
import { errorMessage } from '@/lib/api'
import { changeCount, problemCount, readBridge, type Snapshot } from '@/app/sync/api'

/*
 * One copy of the playlist-sync state and one polling loop, shared by the
 * Playlist sync page and the marker in the navigation. It follows the same
 * pattern as use-status: the state lives in this module, the first subscriber
 * starts the loop and the last one stops it.
 *
 * With only the navigation subscribed it reads once a minute. While the
 * Playlist sync page is open it reads every 15 seconds.
 */

const PAGE_MS = 15_000
const BACKGROUND_MS = 60_000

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

let reading: Promise<Snapshot | null> | undefined

// Reads are numbered, so an answer that arrives after a later read's answer
// (a poll overtaken by the read that follows an action) is not shown over it.
let asked = 0
let shown = 0

async function readNow(): Promise<Snapshot | null> {
  const turn = ++asked
  try {
    const snapshot = await readBridge<Snapshot>()
    if (turn < shown) return state.snapshot
    shown = turn
    set({ snapshot, error: '' })
    return snapshot
  } catch (err) {
    if (turn < shown) return state.snapshot
    set({ ...state, error: errorMessage(err, 'Playlist sync could not be loaded.') })
    return null
  }
}

/** Reads the state now. Resolves to the new snapshot, or null if the read failed. */
export const refreshBridge = () => readNow()

/** The first read of a page: shared, so two subscribers that mount together ask once. */
function firstRead() {
  reading ??= readNow().finally(() => {
    reading = undefined
  })
  return reading
}

function schedule() {
  clearTimeout(timer)
  if (listeners.size === 0) return
  timer = setTimeout(
    async () => {
      if (!document.hidden) await refreshBridge()
      schedule()
    },
    watchers > 0 ? PAGE_MS : BACKGROUND_MS,
  )
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  if (listeners.size === 1) void firstRead().then(schedule)
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) clearTimeout(timer)
  }
}

const read = () => state
const readOnServer = () => INITIAL

/** `watch` is set by the page that shows the state, to read it more often. */
export function useBridge(watch = false): BridgeStore {
  React.useEffect(() => {
    if (!watch) return
    watchers += 1
    void firstRead().then(schedule)
    return () => {
      watchers -= 1
      schedule()
    }
  }, [watch])
  return React.useSyncExternalStore(subscribe, read, readOnServer)
}

/** Pairs that need a visit: changes to apply, problems to decide on, or a failed check. */
export function pairsToReview(snapshot: Snapshot | null): number {
  if (!snapshot) return 0
  return snapshot.pairs.filter((pair) => {
    const plan = snapshot.plans.find((item) => item.pairId === pair.id)
    return pair.error || changeCount(plan) > 0 || problemCount(plan) > 0
  }).length
}
