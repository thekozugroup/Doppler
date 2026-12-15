import { canonicalKey } from './apple-music.ts'
import { applyFailed } from './bridge/outcome.ts'
import { additionReady, type Pair, type Plan } from './bridge/types.ts'
import { formatCount } from './format.ts'
import type { PlaylistView } from './store.ts'

/*
 * What the Playlists page lists. A playlist can be downloaded, kept the same
 * on both services, or both. A sync pair and the download of its Apple Music
 * playlist are one playlist to the person, so they are one entry.
 */
export interface Entry {
  key: string
  href: string
  name: string
  artwork?: string
  pair?: Pair
  plan?: Plan
  playlist?: PlaylistView
}

const pairHref = (id: string) => `/playlist?pair=${encodeURIComponent(id)}`
const urlHref = (url: string) => `/playlist?url=${encodeURIComponent(url)}`

export function buildEntries(playlists: PlaylistView[], pairs: Pair[], plans: Plan[]): Entry[] {
  const byKey = new Map(playlists.map((playlist) => [canonicalKey(playlist.url), playlist]))
  const joined = new Set<string>()
  const entries: Entry[] = pairs.map((pair) => {
    const key = pair.downloadUrl ? canonicalKey(pair.downloadUrl) : ''
    const playlist = key ? byKey.get(key) : undefined
    if (playlist) joined.add(key)
    return {
      key: `pair:${pair.id}`,
      href: pairHref(pair.id),
      name: pair.name,
      artwork: pair.artwork || playlist?.artwork || undefined,
      pair,
      plan: plans.find((plan) => plan.pairId === pair.id),
      playlist,
    }
  })
  for (const playlist of playlists) {
    const key = canonicalKey(playlist.url)
    if (joined.has(key)) continue
    entries.push({
      key: `url:${key}`,
      href: urlHref(playlist.url),
      name: playlist.name,
      artwork: playlist.artwork || undefined,
      playlist,
    })
  }
  return entries
}

/** The entry an address names: `pair` is a pair id, `url` a downloaded playlist's address. */
export function findEntry(
  entries: Entry[],
  asked: { pair?: string | null; url?: string | null },
): Entry | undefined {
  if (asked.pair) return entries.find((entry) => entry.pair?.id === asked.pair)
  if (!asked.url) return undefined
  const key = canonicalKey(asked.url)
  return entries.find((entry) => entry.playlist && canonicalKey(entry.playlist.url) === key)
}

/** Changes and problems waiting for a decision or an apply. */
export const toReview = (plan?: Plan) =>
  plan?.state === 'pending'
    ? plan.additions.length + plan.removals.length + (plan.issues?.length || 0)
    : 0

/** Tracks the person has to decide on before anything can be applied, plus problems. */
export const toDecide = (plan?: Plan) =>
  plan?.state === 'pending'
    ? plan.additions.filter((match) => !additionReady(match)).length + (plan.issues?.length || 0)
    : 0

export interface EntryStatus {
  /** One of the `status-*` classes, or empty for no colour. */
  tone: '' | 'status-ok' | 'status-warn' | 'status-bad' | 'status-busy'
  label: string
  /** Whether the entry is waiting for the person. */
  attention: boolean
}

/** One status for an entry: the most pressing thing about its sync and its download. */
export function entryStatus(entry: Entry, downloaderOffline = false): EntryStatus {
  const { pair, plan, playlist } = entry
  if (pair?.error || applyFailed(pair || {}, plan))
    return {
      tone: 'status-bad',
      label: applyFailed(pair || {}, plan) ? 'Last apply failed' : 'Last check failed',
      attention: true,
    }
  if (playlist?.status === 'failed')
    return { tone: 'status-bad', label: 'Last download failed', attention: true }
  const waiting = toReview(plan)
  if (waiting)
    return {
      tone: 'status-warn',
      label: `${formatCount(waiting, 'change')} to review`,
      attention: true,
    }
  if (playlist?.status === 'running')
    return downloaderOffline
      ? { tone: 'status-warn', label: 'Download interrupted', attention: false }
      : {
          tone: 'status-busy',
          label: playlist.progress?.total
            ? `Downloading ${playlist.progress.current} of ${playlist.progress.total}`
            : 'Downloading',
          attention: false,
        }
  if (playlist?.status === 'partial')
    return { tone: 'status-warn', label: 'Some tracks missing', attention: false }
  if (pair && !pair.checkedAt) return { tone: '', label: 'Not checked yet', attention: false }
  if (pair && !pair.enabled) return { tone: '', label: 'Hourly checks paused', attention: false }
  if (!pair && playlist?.status === 'idle')
    return { tone: '', label: 'Waiting for first download', attention: false }
  return { tone: 'status-ok', label: pair ? 'In sync' : 'Up to date', attention: false }
}
