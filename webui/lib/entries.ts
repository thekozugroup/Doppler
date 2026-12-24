import { canonicalKey } from './apple-music.ts'
import { applyFailed } from './bridge/outcome.ts'
import {
  additionReady,
  PLAN_MAX_AGE_MS,
  SEVERAL_FIT,
  type Match,
  type Pair,
  type Plan,
  type Issue,
  type Track,
} from './bridge/types.ts'
import { formatCount } from './format.ts'
import type { PlaylistView } from './store.ts'

/*
 * What the Playlists page lists. A playlist can be downloaded, synced between
 * the two services, or both. A sync and the download of its Apple Music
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
  /** A check of the sync is running, started here or anywhere else. */
  checking?: boolean
}

const pairHref = (id: string) => `/playlist?pair=${encodeURIComponent(id)}`
const urlHref = (url: string) => `/playlist?url=${encodeURIComponent(url)}`

export function buildEntries(
  playlists: PlaylistView[],
  pairs: Pair[],
  plans: Plan[],
  checking?: string,
): Entry[] {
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
      ...(checking === pair.id ? { checking: true } : {}),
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

/** Changes and problems of a check that is still waiting. Zero means there is nothing to show. */
export const toReview = (plan?: Plan) =>
  plan?.state === 'pending'
    ? plan.additions.length + plan.removals.length + (plan.issues?.length || 0)
    : 0

/** Tracks the person has to decide on before anything can be applied, plus problems. */
export const toDecide = (plan?: Plan) => (plan?.state === 'pending' ? undecided(plan) : 0)

const undecided = (plan: Plan) =>
  plan.additions.filter((match) => !additionReady(match)).length + (plan.issues?.length || 0)

/**
 * Whether the following service cannot make the removals of this check. The
 * engine sets `blocked` on a check exactly when it lists removals and the
 * provider it would write to has `canRemove` false.
 */
export const removalsByHand = (plan?: Plan) =>
  Boolean(plan?.state === 'pending' && plan.blocked && plan.removals.length)

/**
 * Whether the playlist page has changes to show. A check whose changes were
 * all written has none left: the engine marks it applied only when nothing
 * was held back and no problem track waits.
 */
export function reviewShown(plan?: Plan): boolean {
  if (!plan || plan.state === 'applied') return false
  return plan.state !== 'pending' || toReview(plan) > 0
}

/** What Apply would write: additions with a recording nothing is in doubt about, and removals the service can make. */
export function readyToApply(plan?: Plan): { additions: number; removals: number } {
  if (plan?.state !== 'pending') return { additions: 0, removals: 0 }
  return {
    additions: plan.additions.filter(additionReady).length,
    removals: removalsByHand(plan) ? 0 : plan.removals.length,
  }
}

/** The one line that says what is waiting: "4 to decide · 2 waiting to apply", or "2 ready to apply". Empty when nothing is. */
export function waitingLabel(plan?: Plan, now = Date.now()): string {
  const ready = readyToApply(plan)
  const decide = toDecide(plan)
  const byHand = removalsByHand(plan) ? plan!.removals.length : 0
  const apply = ready.additions + ready.removals
  // Apply is unavailable while a track to add is undecided, so what is ready
  // then waits. A problem track does not hold it back. Nor can changes be
  // applied that are older than a check may be: they wait for a new check.
  const held =
    plan?.state === 'pending' &&
    (plan.additions.some((match) => !additionReady(match)) ||
      now - Date.parse(plan.createdAt) > PLAN_MAX_AGE_MS)
  return [
    decide ? `${decide} to decide` : '',
    apply ? `${apply} ${held ? 'waiting' : 'ready'} to apply` : '',
    byHand ? `${byHand} to remove yourself` : '',
  ]
    .filter(Boolean)
    .join(' · ')
}

/**
 * A name for each addition that stays the same when another one leaves the
 * list: the track's id, and which of the additions with that id it is. With
 * the position in the name, every row below one that left would be drawn anew,
 * and lose its focus and the text in its search field.
 */
export function additionRows(additions: readonly Match[]): string[] {
  const seen = new Map<string, number>()
  return additions.map(({ source }) => {
    const count = seen.get(source.id) ?? 0
    seen.set(source.id, count + 1)
    return `${source.id}#${count}`
  })
}

/** The Apply button, naming exactly what it writes: "Apply 2 additions and 1 removal". */
export function applyLabel(plan?: Plan): string {
  const ready = readyToApply(plan)
  const parts = [
    ready.additions ? formatCount(ready.additions, 'addition') : '',
    ready.removals ? formatCount(ready.removals, 'removal') : '',
  ].filter(Boolean)
  return parts.length ? `Apply ${parts.join(' and ')}` : 'Apply'
}

/** The status of a sync while an apply is writing its changes. */
export const APPLYING_LABEL = 'Applying changes…'
/** The status of a sync whose last check was made under other library rules. */
export const RULES_CHANGED_LABEL = 'Rules changed · check again'
/** The status of a sync whose last check was made with other options. */
export const OPTIONS_CHANGED_LABEL = 'Options changed · check again'

export interface EntryStatus {
  /** One of the `status-*` classes, or empty for no colour. */
  tone: '' | 'status-ok' | 'status-warn' | 'status-bad' | 'status-busy'
  label: string
  /**
   * Whether the playlist is waiting for the person. True exactly when the
   * tone is a warning or a failure, or was before a check that now runs: both
   * are used only for something the person can act on, on this playlist's page.
   */
  attention: boolean
  /** Set when the status of a synced playlist is about its download, which has a section of its own. */
  about?: 'download'
  /** The other thing that waits, where the download failed and the sync has changes. */
  also?: { label: string; about?: 'download' }
}

/** A download that is not running and has no result. One that was cut short by a restart has been downloaded before. */
export const idleLabel = (playlist: { lastDownloaded: string | null }) =>
  playlist.lastDownloaded ? 'Waiting for the next check' : 'Waiting for first download'

/** Which track is being downloaded. How many there are is not known in the first download. */
const downloadingLabel = ({ progress }: PlaylistView) =>
  progress?.total
    ? `Downloading ${progress.current} of ${progress.total}`
    : progress?.current
      ? `Downloading track ${progress.current}`
      : 'Downloading'

/** One status for an entry: the most pressing thing about its sync and its download. */
export function entryStatus(
  entry: Entry,
  downloaderOffline = false,
  now = Date.now(),
): EntryStatus {
  const { pair, plan, playlist } = entry
  // A check that runs is always shown. The entry keeps its place in the list
  // until the check has said something else.
  if (pair && entry.checking) {
    const { attention } = entryStatus({ ...entry, checking: undefined }, downloaderOffline, now)
    const changes = !pair.error && !applyFailed(pair, plan) && waitingLabel(plan, now)
    return changes
      ? { tone: 'status-warn', label: `${changes} · checking…`, attention }
      : { tone: 'status-busy', label: 'Checking…', attention }
  }
  const about = pair ? { about: 'download' as const } : {}
  if (pair?.error || applyFailed(pair || {}, plan))
    return {
      tone: 'status-bad',
      label: applyFailed(pair || {}, plan) ? 'Last apply failed' : 'Last check failed',
      attention: true,
    }
  // An apply is writing these changes now. What it leaves to decide still waits,
  // so the entry keeps its place in the list.
  if (plan?.state === 'applying') {
    const failed = playlist?.status === 'failed'
    const some = playlist?.status === 'partial' && Boolean(playlist.lastError)
    return {
      ...(plan.lost
        ? { tone: '', label: 'Apply not confirmed' }
        : { tone: 'status-busy', label: APPLYING_LABEL }),
      attention: failed || some || undecided(plan) > 0,
      ...(failed || some
        ? {
            also: {
              label: failed ? 'last download failed' : 'some downloads failed',
              about: 'download',
            },
          }
        : {}),
    }
  }
  const waiting = waitingLabel(plan, now)
  if (playlist?.status === 'failed')
    return {
      tone: 'status-bad',
      label: 'Last download failed',
      attention: true,
      ...about,
      ...(waiting ? { also: { label: waiting } } : {}),
    }
  if (waiting)
    return {
      tone: 'status-warn',
      label: waiting,
      attention: true,
      ...(playlist?.status === 'partial' && playlist.lastError
        ? { also: { label: 'some downloads failed', about: 'download' } }
        : {}),
    }
  if (playlist?.status === 'running')
    return downloaderOffline
      ? // The downloader being offline is said once, by the notice above the list.
        { tone: '', label: 'Download interrupted', attention: false }
      : {
          tone: 'status-busy',
          label: downloadingLabel(playlist),
          attention: false,
        }
  // Said before what is only a gap at Apple: these can be got another time.
  if (playlist?.status === 'partial' && playlist.lastError)
    return {
      tone: 'status-warn',
      // Beside a sync, "tracks failed" could be read as a failed sync.
      label: pair ? 'Some downloads failed' : 'Some tracks failed',
      attention: true,
      ...about,
    }
  // The last check was made under other rules or options, so it no longer
  // says "in sync". Said before a download that lacks tracks: that stays so,
  // and this is over with the next check.
  if (pair?.checkedAt && pair.stale)
    return {
      tone: '',
      label: pair.stale === 'options' ? OPTIONS_CHANGED_LABEL : RULES_CHANGED_LABEL,
      attention: false,
    }
  // Tracks Apple does not offer: nothing the person can do about them here.
  if (playlist?.status === 'partial')
    return { tone: '', label: 'Some tracks missing', attention: false }
  if (pair && !pair.checkedAt) return { tone: '', label: 'Not checked yet', attention: false }
  if (pair && !pair.enabled) return { tone: '', label: 'Hourly checks paused', attention: false }
  if (!pair && playlist?.status === 'idle')
    return { tone: '', label: idleLabel(playlist), attention: false }
  return { tone: 'status-ok', label: pair ? 'In sync' : 'Up to date', attention: false }
}

/** Playlists waiting for the person: the number on the Playlists page and in the navigation. */
export const attentionCount = (entries: Entry[]) =>
  entries.filter((entry) => entryStatus(entry).attention).length

/** Whether an error is fixed by connecting a service again, so the link to Sync services belongs beside it. */
export const mentionsReconnect = (text?: string | null) =>
  /disconnect and reconnect|not connected|connect (apple|youtube)/i.test(text || '')

/** The choices of a sync in one line, for the closed Options group: "Additions and removals · you review everything · library rules on". */
export function optionsSummary(options: {
  mode: 'add' | 'mirror'
  auto: 'off' | 'additions' | 'all'
  rules: boolean
  download: boolean
}): string {
  return [
    options.mode === 'mirror' ? 'Additions and removals' : 'Additions only',
    options.auto === 'all'
      ? 'added and removed automatically'
      : options.auto === 'additions'
        ? 'verified tracks added automatically'
        : 'you review everything',
    `library rules ${options.rules ? 'on' : 'off'}`,
    options.download ? 'Apple Music playlist downloaded' : '',
  ]
    .filter(Boolean)
    .join(' · ')
}

/** Whether the service withdrew the recording that was chosen. The engine's sentence says so. */
export const recordingGone = (match: Match): boolean =>
  !match.target && Boolean(match.reason?.includes(' no longer has the recording “'))
const notSearched = (match: Match) => Boolean(match.reason?.startsWith('Not searched'))
/** How many tracks to add were not searched for, because the day's allowance was used up. */
export const unsearched = (plan: Plan): number => plan.additions.filter(notSearched).length
/** Why a track to add has no recording yet, and what the person can do about it. */
export function waitingNote(match: Match): string {
  const { candidates, reason = '' } = match
  if (recordingGone(match))
    return `${reason}. ${candidates.length ? 'Choose another.' : 'Select Search to look for another, or Never add.'}`
  if (candidates.length > 1 && reason === SEVERAL_FIT)
    return 'Several recordings fit. Choose the right one.'
  if (candidates.length)
    return `No clear match was found. Choose ${candidates.length === 1 ? 'the recording if it is' : 'a recording if one is'} right, or select Search or Never add.`
  if (notSearched(match))
    return 'Not searched for yet: today’s search allowance is used up. The next check after it resets searches for it.'
  return 'No matching recording was found. Select Search to look for it by another name, or Never add.'
}

type Listed = Pick<Match, 'candidates' | 'target'> & Pick<Issue, 'suggestedId'>
export interface SearchOutcome {
  text: string
  /** Whether the row changed. */
  changed: boolean
}
/** What a search for one row brought, by what the row listed before and after it. */
export function searchOutcome(before: Listed, after: Listed, query?: string): SearchOutcome {
  const known = new Set(before.candidates.map((track) => track.id))
  const added = after.candidates.filter((track) => !known.has(track.id)).length
  const words = query ? ` for “${query}”` : ' for this track'
  const verb = added === 1 ? 'was' : 'were'
  const recordings = formatCount(added, 'recording')
  const found =
    added > 0 &&
    (known.size
      ? `${recordings}${query ? words : ''} ${verb} added to the list.`
      : `${recordings} ${verb} found${words}.`)
  // A result that is the only clear match is chosen for a track that had none.
  const target = before.target ? undefined : after.target
  // For a problem track the best one is suggested, and preselected.
  const suggested =
    after.suggestedId === before.suggestedId
      ? undefined
      : after.candidates.find((track) => track.id === after.suggestedId)
  const named = (track: Track | undefined, state: string) =>
    track && `“${[track.title, track.album].filter(Boolean).join(' · ')}” is now ${state}.`
  const text = [found, named(target, 'chosen'), named(suggested, 'suggested')]
    .filter(Boolean)
    .join(' ')
  return text
    ? { text, changed: true }
    : { text: `Nothing${known.size ? ' new' : ''} was found${words}.`, changed: false }
}
