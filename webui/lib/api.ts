'use client'

/*
 * The client's whole view of the server.
 *
 * Everything goes through `request` here, so a failure always has a message
 * the caller can show. Playlists, settings and the cookie state are the
 * server's own types, imported as types only. The status snapshot is declared
 * here and the status route is checked against it. The small answers of the
 * other routes are written out at each call below.
 */
import type { SettingsV2 } from '@/lib/settings'
import type { CookieStatus, PlaylistView } from '@/lib/store'

export type Playlist = PlaylistView
export type CookieState = CookieStatus
export type Settings = SettingsV2

export interface DownloaderState {
  alive: boolean
  state: string | null
  cycle: number | null
  lastHeartbeat: string | null
  detail: string
}

export interface StatusSummary {
  total: number
  idle: number
  running: number
  complete: number
  partial: number
  failed: number
  songs: number
}

export interface StatusSnapshot {
  playlists: Playlist[]
  summary: StatusSummary
  downloader: DownloaderState
  cookies: CookieState
  settings: Pick<
    Settings,
    'frequency' | 'outputLocation' | 'playlistM3uDir' | 'songCodec' | 'downloadMode'
  >
}

/** An error whose message was written for the person using the page, and is shown as it is. */
export class ShownError extends Error {}

export class ApiError extends ShownError {
  readonly status: number
  readonly detail?: string
  /** The server answered with an error and no sentence of its own, so the message only gives the status. */
  readonly generic: boolean
  /** Something other than the web UI answered, such as a proxy's sign-in page. Trying again does not help. */
  readonly foreign: boolean

  constructor(message: string, status: number, detail?: string, generic = false, foreign = false) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.detail = detail
    this.generic = generic
    this.foreign = foreign
  }
}

/** Said whenever a request gets no answer at all. */
const UNREACHABLE = 'The web UI cannot be reached. Check that it is running, then try again.'

/*
 * Whether the web UI answered the last request. What failed because it could not
 * be reached is shown until something is done about it, which is often longer
 * than that is true: see `reasonNow`.
 */
let reachable = true
const watching = new Set<() => void>()
function reached(now: boolean) {
  if (reachable === now) return
  reachable = now
  for (const tell of watching) tell()
}
export const isReachable = () => reachable
export function onReachable(tell: () => void) {
  watching.add(tell)
  return () => void watching.delete(tell)
}

/** A reason as it is said once the web UI answers again: it no longer cannot be reached. */
export const reasonNow = (reason: string, answers: boolean) =>
  answers
    ? reason
        .replace(UNREACHABLE, 'No answer came. Try again.')
        .replace(
          'The web UI cannot be reached. Check that it is running, then press Enter',
          'No answer came. Press Enter',
        )
    : reason

/** The session ended while the page was open: go back to sign-in, and return here after it. */
function sessionEnded(): string {
  window.location.assign(
    `/sign-in?ended=1&next=${encodeURIComponent(window.location.pathname + window.location.search)}`,
  )
  return 'Your session ended. Sign in again.'
}

/** The message of a failed request or a ShownError, or `fallback` for anything else that was thrown. */
export const errorMessage = (error: unknown, fallback: string) =>
  error instanceof ShownError ? error.message : fallback

/**
 * Whether a failed request leaves open what the server did: no answer came, or
 * one that is not the web UI's or gives no reason, such as a proxy that stopped
 * waiting. The work may be done, or still be going on.
 */
export const outcomeUnknown = (error: unknown): error is ApiError =>
  error instanceof ApiError && (error.status === 0 || error.foreign || error.generic)

/**
 * "The rules were not saved." as it is said when nobody can tell: "It is not
 * known whether the rules were saved." Anything else, such as "The check did
 * not finish.", is true either way and stays as it is.
 */
export function notKnown(what: string): string {
  if (what === 'Not saved.') return 'It is not known whether this was saved.'
  const [, first, rest, verb, done] = what.match(/^(\S+)(.*?) (was|were) not (.+)$/) ?? []
  if (!first) return what
  // The first word of the sentence, unless it is the name of a service.
  const subject = /^(The|Your|Hourly)$/.test(first) ? first.toLowerCase() : first
  return `It is not known whether ${subject}${rest} ${verb} ${done}`
}

/**
 * Why an action failed, for showing next to it. `what` says what did not
 * happen: "The playlist was not removed." It is said as unknown when the
 * request got no answer that tells.
 */
export function actionError(error: unknown, what: string): string {
  if (outcomeUnknown(error))
    return `${notKnown(what)} ${
      // An answer without a reason has nothing to add.
      error.generic ? 'Try again.' : error.message
    }`
  return errorMessage(error, `${what} Try again.`)
}

/**
 * A failure reason for a page that reads again by itself. The reason's own
 * "try again" names an action the page has no button for, so it is replaced.
 */
export const whileRetrying = (reason: string) =>
  `${reason
    .replace(/,? then try again\.$/i, '.')
    .replace(/ Try again\.$/i, '')
    // "Could not be loaded" is what "not updating" already says.
    .replace(/^[^.]* could not be loaded\.$/i, '')} This page tries again by itself.`.trim()

/** `fallback` is said when the server answers with an error and no message of its own. */
export async function request<T>(path: string, init?: RequestInit, fallback?: string): Promise<T> {
  let response: Response
  try {
    // `no-cache` asks the server every time and lets it answer "unchanged",
    // which the polled routes do with an ETag.
    // The header tells the server that its own page asks: another site's
    // page cannot set it. See `isCrossSiteWrite` in proxy.ts.
    response = await fetch(path, {
      cache: 'no-cache',
      ...init,
      headers: { 'X-Requested-With': 'gamdl', ...init?.headers },
    })
  } catch {
    // A rejected fetch means the browser could not reach the server at all,
    // usually because the container is restarting.
    reached(false)
    throw new ApiError(UNREACHABLE, 0)
  }

  let text: string
  try {
    text = await response.text()
  } catch {
    // The connection was lost in the middle of the answer.
    reached(false)
    throw new ApiError(UNREACHABLE, 0)
  }
  reached(true)
  let payload: unknown = null
  let foreign = false
  if (text) {
    try {
      payload = JSON.parse(text)
    } catch {
      // The web UI only ever answers a request here with JSON.
      foreign = response.ok
    }
  }

  if (response.status === 401 && typeof window !== 'undefined') {
    throw new ApiError(sessionEnded(), 401)
  }

  // An answer that is not the web UI's: a sign-in page from a proxy in front of it, or a captive portal.
  if (foreign)
    throw new ApiError(
      'Something other than the web UI answered. Check the address and any proxy in front of it.',
      response.status,
      undefined,
      false,
      true,
    )

  if (!response.ok) {
    const body = (payload ?? {}) as { error?: string; detail?: string }
    throw new ApiError(
      body.error ||
        fallback ||
        `The server answered with an error (${response.status}). Try again.`,
      response.status,
      body.detail,
      !body.error && !fallback,
    )
  }

  return payload as T
}

/*
 * The type argument to `request` is an assertion, not a check: nothing makes
 * TypeScript compare it against what the route hands back. The route in
 * app/api/** is the contract.
 */
export const api = {
  status: () => request<StatusSnapshot>('/api/status'),
  settings: () => request<Settings>('/api/settings'),

  /** The saved settings, flat, plus whether the daemon could be woken. */
  saveSettings: (settings: Partial<Settings>) =>
    request<Settings & { reloadRequested: boolean }>('/api/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(settings),
    }),

  addPlaylist: (url: string) =>
    request<{ url: string; name: string | null; syncRequested: boolean; detail?: string }>(
      '/api/playlists',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url }),
      },
    ),

  /** `removed` lists every stored spelling of the URL that was dropped. */
  removePlaylist: (url: string) =>
    request<{ removed: string[] }>('/api/playlists', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url }),
    }),

  /** `scope` is the requested URLs, or the string 'all'. */
  sync: (urls?: string[]) =>
    request<{ requested: boolean; scope: string[] | 'all' }>('/api/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(urls?.length ? { urls } : {}),
    }),

  cookies: () => request<CookieState>('/api/cookies'),

  uploadCookies: (file: File) => {
    const form = new FormData()
    form.append('file', file)
    return request<{ files: string[]; status: CookieState }>('/api/cookies', {
      method: 'POST',
      body: form,
    })
  },

  deleteCookies: () => request<{ removed: string[] }>('/api/cookies', { method: 'DELETE' }),

  /** The last lines of the log, or the last of all its lines that contain a text. */
  logs: (lines: number, contains = '') =>
    request<{
      logs: string
      missing: boolean
      lines?: number
      message?: string
      updatedAt: string
    }>(`/api/logs?lines=${lines}${contains ? `&contains=${encodeURIComponent(contains)}` : ''}`),
}
