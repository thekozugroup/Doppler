'use client'

import * as React from 'react'
import { api, ApiError, type StatusSnapshot, errorMessage } from '@/lib/api'
import { inOrder, withoutPlaylists } from '@/lib/status'

/*
 * One polling loop for the whole app, however many components read it.
 *
 * The state lives in this module, outside React. The first component to
 * subscribe starts the loop and the last to leave stops it, so the top bar and
 * the library page share one request and one copy of the data: an optimistic
 * change made on one shows on the other. The loop stops while the tab is
 * hidden (coming back reads at once) and speeds up while the downloader is
 * running a download, which is the only time fresh data matters.
 */

const ACTIVE_MS = 3_000
const IDLE_MS = 15_000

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
  hidePlaylist: (url: string) => () => void
  watchClosely: () => void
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
 * `received` is the status as the server last gave it. What the page shows is
 * that without the playlists being removed, so a removal is seen at once and
 * no read that arrives while it is on its way brings the row back.
 */
let received: StatusSnapshot | null = null
const removing = new Set<string>()
// Until this time the status is read at the faster pace, because a download is about to start.
let closelyUntil = 0

const reads = inOrder()

// The last answer as text. A read that brings the same answer changes nothing,
// so no subscriber renders again for it.
let lastText = ''

const shown = () => (received ? withoutPlaylists(received, removing) : null)

/** Reads the status again now. Called after a change made here or on another screen. */
export async function refreshStatus() {
  const turn = reads.ask()
  try {
    const answer = await api.status()
    if (!reads.current(turn)) return
    const text = JSON.stringify(answer)
    if (text === lastText && received && !state.error && !state.loading) return
    lastText = text
    received = answer
    set({ data: shown(), error: null, unreachable: false, loading: false })
  } catch (err) {
    if (!reads.current(turn)) return
    set({
      ...state,
      error: errorMessage(err, 'The web UI did not answer.'),
      // Status 0 is how the request helper marks a failed connection.
      unreachable: !(err instanceof ApiError) || err.status === 0,
      loading: false,
    })
  }
}

/**
 * Takes a playlist out of what is shown while its removal is on its way.
 * Call the function it returns once the removal is answered and, after a
 * success, the status has been read again: a failed removal then shows the
 * row where it was.
 */
function hidePlaylist(url: string) {
  removing.add(url)
  set({ ...state, data: shown() })
  return () => {
    removing.delete(url)
    set({ ...state, data: shown() })
  }
}

/** Reads the status often for a while: something was started that will show in it shortly. */
function watchClosely() {
  closelyUntil = Date.now() + 30_000
  clearTimeout(timer)
  if (listeners.size > 0) timer = setTimeout(tick, 1_500)
}

function interval() {
  if (Date.now() < closelyUntil) return ACTIVE_MS
  // A download marked as running while the downloader is gone will not move, so it is
  // not worth the faster pace.
  const downloading = state.data?.downloader.alive && state.data.summary.running > 0
  return downloading ? ACTIVE_MS : IDLE_MS
}

// The read the loop is waiting for. A second call while it is on its way joins it.
let ticking: Promise<void> | undefined

function tick() {
  // Nothing is read while the tab is hidden: nobody is looking at it. The
  // visibilitychange listener calls this again when the tab is shown.
  if (document.hidden) return
  clearTimeout(timer)
  ticking ??= refreshStatus().finally(() => {
    ticking = undefined
    // One timer at a time, whatever was set while the read was on its way.
    clearTimeout(timer)
    if (listeners.size > 0 && !document.hidden) timer = setTimeout(tick, interval())
  })
}

// Coming back to the tab reads at once, and starts the loop again.
function onVisible() {
  if (!document.hidden) tick()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  if (listeners.size === 1) {
    document.addEventListener('visibilitychange', onVisible)
    tick()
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
  return { ...snapshot, refresh: refreshStatus, hidePlaylist, watchClosely }
}
