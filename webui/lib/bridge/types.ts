export type Provider = 'apple' | 'youtube'
export interface Track {
  id: string
  title: string
  artist: string
  isrc?: string
  duration?: number
  /** The playlist entry, as opposed to the recording: a YouTube playlist item
   *  id or an Apple library song id. Survives the recording being replaced. */
  entryId?: string
  album?: string
  /** YYYY or YYYY-MM-DD, as the service reports it. */
  releaseDate?: string
  compilation?: boolean
  /** The service marks this as the clean (censored) edit. */
  clean?: boolean
  /** The service still lists the entry but can no longer play it. */
  unavailable?: boolean
  /** Address of a small square cover image, on the service's own image host. */
  artwork?: string
}
export interface Playlist {
  id: string
  name: string
  count?: number
  editable: boolean
  artwork?: string
  /** Apple only: a URL the downloader accepts for this playlist. */
  url?: string
}
/**
 * Whether a recording is the original release.
 * - `verified`: the verifier model confirmed it.
 * - `clean`: the built-in rules found nothing wrong.
 * - `suspect`: a rule or the model flagged it; it needs a person's decision.
 */
export interface Verdict {
  status: 'verified' | 'clean' | 'suspect'
  by: 'rules' | 'model'
  issues: string[]
  originalAlbum?: string
  originalYear?: number
  /** A person chose to keep a suspect recording. */
  accepted?: boolean
  /**
   * What the built-in checks had flagged before the decision model said the
   * recording follows the rules. Such a recording is shown as passing, but is
   * never added without a person: the model read text an uploader wrote.
   */
  cleared?: string[]
}
export interface Pair {
  id: string
  name: string
  source: Provider
  sourceId: string
  destinationId: string
  sourceName: string
  destinationName: string
  /** Cover of the Apple Music playlist, or failing that of its first track. */
  artwork?: string
  /** Tracks on the leading playlist at the last check that finished. */
  trackCount?: number
  mode: 'add' | 'mirror'
  interval: number
  enabled: boolean
  /**
   * What the watcher may apply without review. Unset: nothing.
   * `additions`: matched recordings that pass the original-release check.
   * `all`: those, plus removals while they stay a small share of the playlist.
   */
  auto?: 'additions' | 'all'
  /** Check every addition against the original-release rules. On by default. */
  eraCheck?: boolean
  /** The Apple playlist URL handed to the downloader, when linked. */
  downloadUrl?: string
  /** Source recordings the user chose not to carry over. */
  skipped?: string[]
  /** Flagged recordings the user chose to keep as they are. */
  accepted?: string[]
  checkedAt?: string
  syncedAt?: string
  error?: string
  /**
   * The library rules, or the options of this sync, changed after the last
   * check, so what it found (changes that waited were discarded) no longer
   * holds. Unset by the next check that finishes.
   */
  stale?: 'rules' | 'options'
  /**
   * The waiting changes an automatic run last reported as "Nothing applied",
   * so the same line is not written to Activity on every run.
   */
  nothingApplied?: string
}
/** The reason of a match with two or more recordings that pass as the track. */
export const SEVERAL_FIT = 'Several recordings fit'
export interface Match {
  source: Track
  target?: Track
  candidates: Track[]
  /** Why there is no `target`. The page words it for a person (`waitingNote`). */
  reason?: string
  verdict?: Verdict
  /** The decision model moved the choice to this recording from the first match. */
  pickedByModel?: boolean
  /** Someone asked for a search for this track, and it still has no candidates. */
  searched?: true
}
/** A playlist entry the service changed or withdrew since the last check. */
export interface Issue {
  id: string
  side: 'source' | 'destination'
  kind: 'unavailable' | 'changed' | 'not-original'
  position: number
  entryId?: string
  /** What the entry was at the last check, when known. */
  was?: Track
  /** What the entry is now. Absent for `unavailable`. */
  now?: Track
  /** The recording of a withdrawn entry nobody can name: there is no `was` to hold it. */
  recordingId?: string
  verdict?: Verdict
  /** Possible replacements, filled in on request to spare API quota. */
  candidates: Track[]
  searched?: boolean
  /** The candidate the checks or the decision model would pick. Never applied without a person. */
  suggestedId?: string
}
/**
 * A track a check lists for removal from the playlist that is copied to,
 * with what tells it from another copy of the same song.
 */
export interface Removal extends Track {
  /** Its place in that playlist, counted from 0 like `Issue.position`. Unset when not known. */
  position?: number
  /**
   * A person replaced this entry with another recording, and the service
   * cannot remove it. Unset: the track is no longer on the leading playlist.
   */
  replaced?: true
}
/** How old the changes of a check may be when they are applied. Older ones need a new check. */
export const PLAN_MAX_AGE_MS = 30 * 60_000

/** Check before recording a decision, starting a search or changing a playlist. */
export function planIsFresh(plan: Pick<Plan, 'createdAt'>, now = Date.now()): boolean {
  if (typeof plan.createdAt !== 'string') return false
  const age = now - Date.parse(plan.createdAt)
  return Number.isFinite(age) && age >= 0 && age <= PLAN_MAX_AGE_MS
}

export interface Plan {
  id: string
  pairId: string
  createdAt: string
  sourceHash: string
  destinationHash: string
  additions: Match[]
  removals: Removal[]
  unmatchedDestination: Track[]
  unchanged: number
  issues?: Issue[]
  /** Positions that differ between the two playlists, ignoring missing tracks. */
  outOfOrder?: number
  /** Removals were left out because a dead source entry could not be named. */
  removalsHeld?: boolean
  /**
   * The playlist that is copied to had tracks at an earlier check, and none
   * now. Whether it was emptied or is read wrongly cannot be told, and what is
   * added again by mistake cannot always be removed, so a person applies this.
   */
  emptied?: boolean
  /** The playlist that is copied from had tracks at an earlier check, and none now. */
  sourceEmptied?: boolean
  /** Why the verifier model was not consulted for this check, if it failed. */
  verifierError?: string
  blocked?: string
  state: 'pending' | 'applying' | 'applied' | 'failed'
  /** Set in the browser only: these were being applied when the web UI stopped answering. */
  lost?: boolean
  error?: string
}
export interface Event {
  id: string
  pairId: string
  name: string
  at: string
  message: string
  status: 'success' | 'error'
}
export interface BridgeState {
  pairs: Pair[]
  plans: Plan[]
  events: Event[]
}
export interface CompareRow {
  state: 'same' | 'moved' | 'missing' | 'extra'
  source?: Track
  destination?: Track
  sourcePosition?: number
  destinationPosition?: number
}
export interface Comparison {
  checkedAt?: string
  rows: CompareRow[]
  sourceCount: number
  destinationCount: number
  moved: number
  missing: number
  extra: number
}
export const providerName = (provider: Provider) =>
  provider === 'apple' ? 'Apple Music' : 'YouTube Music'
export const otherProvider = (provider: Provider): Provider =>
  provider === 'apple' ? 'youtube' : 'apple'
/**
 * What an unattended run may add: ready, and not a recording the decision
 * model chose itself. A recording the built-in checks flagged and only the
 * model cleared also waits, until a person has chosen Keep this recording.
 */
export const additionCertain = (match: Match): boolean =>
  additionReady(match) &&
  !match.pickedByModel &&
  (Boolean(match.verdict?.accepted) || !match.verdict?.cleared?.length)
/** An addition is ready when it has a recording and nothing is in doubt. */
export const additionReady = (match: Match): boolean =>
  Boolean(match.target) && (match.verdict?.status !== 'suspect' || Boolean(match.verdict.accepted))
