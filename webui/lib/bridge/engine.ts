import { firstArtwork } from './artwork.ts'
import { randomUUID } from 'node:crypto'
import { requestSync } from '../control.ts'
import { readAi, verifyTracks, type AiConfig } from './ai.ts'
import { blockedIssues, ruleVerdict } from './era.ts'
import { changedText, formatCount } from '../format.ts'
import { explain, Refusal } from './errors.ts'
import { chooseMatch, fingerprint, sameTrack, scoreReplacement } from './matching.ts'
import {
  plainTitle,
  providerFor,
  QuotaError,
  ServiceError,
  type MusicProvider,
} from './providers.ts'
import { DEFAULT_RULES, rulesEmpty, rulesKey, type Rules } from './rules.ts'
import {
  cleanReplaced,
  locked,
  readMemory,
  readRules,
  readState,
  saveMemory,
  saveState,
  setBefore,
  setPicked,
  type Memory,
  type Replaced,
} from './storage.ts'
import {
  additionCertain,
  additionReady,
  otherProvider,
  PLAN_MAX_AGE_MS,
  providerName,
  type BridgeState,
  type CompareRow,
  type Comparison,
  type Issue,
  type Match,
  type Pair,
  type Plan,
  type Provider,
  type Removal,
  type Track,
  type Verdict,
} from './types.ts'
import { recordingGone } from '../entries.ts'

export type ProviderFactory = (provider: Provider) => Promise<MusicProvider>
export interface AnalyseOptions {
  memory?: Memory
  /** The decision model. Omitted or disabled: the built-in checks run alone. */
  ai?: AiConfig
  verify?: typeof verifyTracks
  /** The library rules. Omitted: original releases only. */
  rules?: Rules
  /**
   * Filled with every search as it is made. A check that fails midway can
   * then keep the searches it paid for.
   */
  searched?: NonNullable<Memory['searches']>
}
const emptyMemory = (): Memory => ({
  source: [],
  destination: [],
  links: {},
  verdicts: {},
})
// One check never sends the model more than this many recordings. The rest
// are picked up by later checks, since verdicts are remembered.
const MODEL_BUDGET = 60
// Automatic removals stop for review past this share of the destination.
const AUTO_REMOVAL_SHARE = 0.25
const SEARCH_TTL = 7 * 24 * 3600_000
const EMPTY_SEARCH_TTL = 24 * 3600_000
// Flagged entries looked up for a replacement in one check, where searching is free.
const SUGGEST_BUDGET = 15
// Candidates kept for one track, counting those a person searched for.
const MAX_CANDIDATES = 12
// How long a replacement is trusted to have been made while the service's
// reading of the playlist does not list the new recording yet.
const REPLACEMENT_GRACE = 10 * 60_000

/** Indexes of `values` that are NOT part of its longest increasing run. */
export function outOfSequence(values: number[]): Set<number> {
  const tails: number[] = []
  const previous: number[] = new Array(values.length).fill(-1)
  values.forEach((value, index) => {
    let low = 0
    let high = tails.length
    while (low < high) {
      const middle = (low + high) >> 1
      if (values[tails[middle]] < value) low = middle + 1
      else high = middle
    }
    if (low > 0) previous[index] = tails[low - 1]
    tails[low] = index
  })
  const kept = new Set<number>()
  for (let at = tails.length ? tails[tails.length - 1] : -1; at >= 0; at = previous[at])
    kept.add(at)
  return new Set(values.map((_, index) => index).filter((index) => !kept.has(index)))
}

/** How the tracks of one playlist line up with the entries of the other. */
interface Alignment {
  /** By source place: the entry that is this track's own counterpart. */
  own: Array<number | undefined>
  /**
   * By source place: the entry a track without one of its own shares with
   * another track (see `Memory.shared`).
   */
  also: Array<number | undefined>
}
/**
 * Line the two playlists up, using known links before metadata. Entries of
 * `destination` at the places in `skip` are nobody's counterpart.
 *
 * This is the one rule every reading of a pair follows: the check, the
 * comparison and a replacement. Tracks are placed in playlist order, those in
 * `shared` after all others, so a sharing track never takes the entry
 * another track needs. It gets a spare copy when there is one, and otherwise
 * the entry it is linked to, while that is another track's own entry. Only
 * one copy of a sharing track shares: a second one listed on the leading
 * playlist is not there yet.
 */
function align(
  source: Track[],
  destination: Track[],
  links: Record<string, string>,
  skip: Iterable<number> = [],
  shared: Set<string> = new Set(),
): Alignment {
  const skipped = new Set(skip)
  const taken = new Set(skipped)
  const own: Alignment['own'] = source.map(() => undefined)
  const also: Alignment['also'] = source.map(() => undefined)
  const places = source.map((_, index) => index)
  const sharing = (index: number) => shared.has(source[index].id)
  // One share is one track: a second copy of it on the leading playlist
  // needs an entry of its own.
  const sharers = new Set<string>()
  const entryOf = (index: number) => {
    const linked = links[source[index].id]
    return linked
      ? destination.findIndex((candidate, place) => !taken.has(place) && candidate.id === linked)
      : -1
  }
  // What is known goes before what looks alike: a track takes the entry it is
  // linked to before a track further up takes that entry for its metadata.
  for (const index of places.filter((at) => !sharing(at))) {
    const at = entryOf(index)
    if (at < 0) continue
    taken.add(at)
    own[index] = at
  }
  // One copy of a sharing track needs no entry; a further copy has the entry
  // that was added for it. That entry is linked, and what is known goes
  // before what looks alike: the further copies take the linked entries that
  // are free, all but the one that the track shared with may hold by its
  // looks alone (it holds it by its link when it took one above).
  const held = new Set(own.flatMap((at) => (at === undefined ? [] : [destination[at].id])))
  for (const id of new Set(places.filter(sharing).map((at) => source[at].id))) {
    const linked = links[id]
    if (!linked) continue
    const copies = places.filter((at) => source[at].id === id)
    const free = destination.filter((item, at) => !taken.has(at) && item.id === linked).length
    const claims = Math.max(0, Math.min(copies.length - 1, free - (held.has(linked) ? 0 : 1)))
    for (const index of copies.slice(0, claims)) {
      const at = entryOf(index)
      taken.add(at)
      own[index] = at
    }
  }
  for (const index of [...places.filter((at) => !sharing(at)), ...places.filter(sharing)]) {
    if (own[index] !== undefined) continue
    const track = source[index]
    const linked = links[track.id]
    // The linked recording goes before a metadata lookalike further up.
    let at = entryOf(index)
    if (at < 0)
      at = destination.findIndex(
        (candidate, place) => !taken.has(place) && sameTrack(track, candidate),
      )
    if (at >= 0) {
      taken.add(at)
      own[index] = at
    } else if (linked && sharing(index) && !sharers.has(track.id)) {
      // An entry is shared with another track only. Once that track is gone,
      // or left out, the first copy has the entry as its own (above) and a
      // further copy is still to add.
      at = destination.findIndex(
        (candidate, place) =>
          !skipped.has(place) &&
          candidate.id === linked &&
          own.some((entry, other) => entry === place && source[other].id !== track.id),
      )
      if (at >= 0) {
        also[index] = at
        sharers.add(track.id)
      }
    }
  }
  // Entries that hold the same recording are one as good as another, so the
  // tracks that took them have them in playlist order: a second copy added at
  // the end is not read as the first one having moved.
  const holders = new Map<string, number[]>()
  own.forEach((at, index) => {
    if (at === undefined) return
    const id = destination[at].id
    holders.set(id, [...(holders.get(id) || []), index])
  })
  for (const tracks of holders.values()) {
    if (tracks.length < 2) continue
    const entries = tracks.map((index) => own[index] as number).sort((a, b) => a - b)
    tracks.forEach((index, nth) => (own[index] = entries[nth]))
  }
  // That may have given the shared entry to a copy of the sharing track
  // itself. The share stays with the other track, so it follows that track to
  // the entry it has now.
  also.forEach((at, index) => {
    if (at === undefined) return
    const other = own.findIndex(
      (place, nth) =>
        place !== undefined &&
        destination[place].id === destination[at].id &&
        source[nth].id !== source[index].id,
    )
    if (other >= 0) also[index] = own[other]
  })
  return { own, also }
}

/**
 * Whether `track` is the old entry of a replacement: one that waits to be
 * removed by hand, or one the service has removed but still lists for a while
 * (`item.removed`). It is nobody's counterpart, and nothing is asked of it. It
 * keeps its place in the lists, so that places in a reading and in the memory
 * of it stay the same.
 */
const isReplaced = (item: Replaced, side: Replaced['side'], track: Track) =>
  item.side === side &&
  (item.entryId ? track.entryId === item.entryId : !item.removed && track.id === item.id)
/** Whether `track` is an old entry the service has removed, but still lists. */
const isRemoved = (item: Replaced, side: Replaced['side'], track: Track) =>
  Boolean(item.removed) && isReplaced(item, side, track)
/** Whether the recording that took the old entry's place is in `tracks`. */
const replacementListed = (item: Replaced, tracks: Track[]) =>
  tracks.some((track) => track.id === item.by && !isReplaced(item, item.side, track))
/**
 * The replacements that still count: the old entry waits for a person to
 * remove it, or the service's reading does not list the new recording yet.
 *
 * A replacement waits while the old entry and the recording that took its
 * place are both in the playlist. Once the person has removed either, the
 * entry is judged like any other again.
 *
 * A service can answer with the playlist as it was a moment before an add.
 * So for a few minutes after a replacement, a reading without the new
 * recording does not end the wait, and the recording is taken to be there
 * (see `lagging`) whether or not the old entry is. An old entry that was
 * removed and is listed all the same is taken to be gone (see `isRemoved`). A
 * record made at a time still to come, or at none, gets no such trust.
 *
 * The minutes are counted up to `readAt`, when the playlists were read.
 */
function standing(
  memory: Memory,
  source: Track[],
  destination: Track[],
  readAt = Date.now(),
): Replaced[] {
  return cleanReplaced(memory.replaced).filter((item) => {
    const tracks = item.side === 'source' ? source : destination
    const listed = replacementListed(item, tracks)
    const made = item.at ? Date.parse(item.at) : NaN
    const recent = made <= Date.now() && readAt - made < REPLACEMENT_GRACE
    return tracks.some((track) => isReplaced(item, item.side, track))
      ? recent || (listed && !item.removed)
      : recent && !listed
  })
}
/**
 * The same for the saved reading. It lists what it listed when it was made,
 * however long ago that is now.
 */
const standingIn = (memory: Memory) =>
  standing(
    memory,
    memory.source,
    memory.destination,
    memory.checkedAt ? Date.parse(memory.checkedAt) : undefined,
  )
/** The replacements among `replaced` that the reading of their playlist does not list yet. */
const lagging = (replaced: Replaced[], source: Track[], destination: Track[]) =>
  replaced.filter((item) => !replacementListed(item, item.side === 'source' ? source : destination))
/** How many tracks the playlist copied from has, also when its reading is late. */
function heldBySource(memory: Memory): number {
  const replaced = standingIn(memory)
  const gone = memory.source.filter((track) =>
    replaced.some((item) => isRemoved(item, 'source', track)),
  )
  const coming = lagging(replaced, memory.source, memory.destination).filter(
    (item) => item.side === 'source',
  )
  return memory.source.length - gone.length + coming.length
}

/**
 * Tells whether a track without an entry waits for a replacement that is not
 * listed yet and was made for nobody's counterpart. The two are paired by name,
 * as a check does. The first track it fits takes it, as it will once it is
 * listed, and an addition would be a second copy.
 * Nothing is remembered of it: the listed entry speaks for itself.
 */
function arrivals(
  unlisted: Replaced[],
  wanted: Track[],
  links: Record<string, string>,
  shared: Set<string>,
) {
  const open = new Set(
    unlisted.filter(
      ({ side, by }) =>
        side === 'destination' &&
        !wanted.some((track) => links[track.id] === by && !shared.has(track.id)),
    ),
  )
  return (track: Track): boolean => {
    for (const item of open)
      if (item.recording && align([track], [item.recording], {}).own[0] === 0)
        return open.delete(item)
    return false
  }
}

/** The source recordings of `memory` that share another track's entry (see `Memory.shared`). */
const sharedIn = (memory: Memory) =>
  new Set(
    (Array.isArray(memory.shared) ? memory.shared : []).filter(
      (id): id is string => typeof id === 'string',
    ),
  )
const setShared = (memory: Memory, shared: Set<string>) => {
  if (shared.size) memory.shared = [...shared]
  else delete memory.shared
}
/** The places in `tracks` of old entries: they wait to be removed, or are removed (see `isReplaced`). */
const waitingAt = (replaced: Replaced[], side: Replaced['side'], tracks: Track[]) =>
  tracks
    .map((_, at) => at)
    .filter((at) => replaced.some((item) => isReplaced(item, side, tracks[at])))

/**
 * The one rule for a track the leading playlist lists more than once. A
 * match is remembered for the recording (`Memory.links`), not for the place
 * in the playlist, so the copies of one track cannot differ: every copy that
 * waits to be added has the same recordings to choose from, the same chosen
 * one, and the same verdict and reason. Whatever changes an addition (a
 * check, a search, a choice, Keep this recording) ends by calling this, so
 * that no caller has to remember the other copies.
 *
 * `lead` is the copy that was just changed; without it the first copy leads.
 * Without `sourceId`, every track of the plan is made to agree.
 */
export function sameForCopies(
  plan: Pick<Plan, 'additions'>,
  sourceId?: string,
  lead?: Match,
): void {
  const leads = new Map<string, Match>()
  if (lead) leads.set(lead.source.id, lead)
  for (const copy of plan.additions) {
    const id = copy.source.id
    if (sourceId !== undefined && id !== sourceId) continue
    const first = leads.get(id)
    if (!first) leads.set(id, copy)
    else if (first !== copy) {
      copy.candidates = [...first.candidates]
      for (const field of ['target', 'reason', 'pickedByModel', 'searched'] as const)
        if (first[field] === undefined) delete copy[field]
        else (copy[field] as Match[typeof field]) = first[field]
      if (first.verdict) copy.verdict = structuredClone(first.verdict)
      else delete copy.verdict
    }
  }
}
/**
 * How the two playlists of `memory` line up, as a check that read the same
 * two playlists would find them: the entry each wanted track has, and the
 * tracks that are not on the other playlist. A choice is settled with this,
 * so that the list it leaves is the list the next check makes.
 */
function settled(pair: Pair, memory: Memory) {
  const replaced = standingIn(memory)
  const skipped = new Set(pair.skipped || [])
  const wanted = memory.source.filter(
    (track) =>
      !skipped.has(track.id) &&
      !replaced.some((item) => isReplaced(item, 'source', track)) &&
      !(track.unavailable && track.title === 'Unavailable track'),
  )
  const hand = waitingAt(replaced, 'destination', memory.destination)
  const { own, also } = align(wanted, memory.destination, memory.links, hand, sharedIn(memory))
  const unlisted = lagging(replaced, memory.source, memory.destination)
  const arrives = arrivals(unlisted, wanted, memory.links, sharedIn(memory))
  const absent = wanted.filter(
    (track, index) =>
      own[index] === undefined &&
      also[index] === undefined &&
      !unlisted.some((item) => item.side === 'destination' && item.by === memory.links[track.id]) &&
      !arrives(track),
  )
  return {
    /** The places in the other playlist that are some track's own entry. */
    taken: new Set(own.filter((at): at is number => at !== undefined)),
    /** The places of old entries (see `isReplaced`). */
    hand: new Set(hand),
    /** By track, as the saved reading holds it: the place of its own entry. */
    entry: new Map(wanted.map((track, index) => [track, own[index]])),
    /** By track: the place of the entry it has or shares. */
    held: new Map(wanted.map((track, index) => [track, own[index] ?? also[index]])),
    /** The tracks that are still to add. */
    absent,
    /** How many wanted tracks are on both playlists. */
    there: wanted.length - absent.length,
  }
}
/**
 * Bring `plan` in line with a decision a person made about a track, which
 * changed `memory` or the options of `pair`. `before` is how the playlists
 * lined up until then.
 *
 * Which copies still wait is not worked out by the caller: it is read from
 * how the playlists line up now, exactly as the next check reads it. A spare
 * entry that holds the chosen recording becomes a copy's own; only one copy
 * shares an entry; any further copy is still to add; a track that is left
 * out wants nothing. So the list this leaves and the list of the next check
 * are the same.
 */
async function settle(
  plan: Plan,
  pair: Pair,
  memory: Memory,
  before: ReturnType<typeof settled>,
  sourceId: string,
): Promise<void> {
  // The saved reading is a cache: it may be gone, or not the one this list
  // was made from. Nothing is read from it then, and the decision is made on
  // the list as it stands.
  const read = plan.additions.every((item) =>
    before.absent.some(
      (track) => track.id === item.source.id && track.entryId === item.source.entryId,
    ),
  )
  if (!read) {
    const copies = plan.additions.filter((item) => item.source.id === sourceId)
    if (pair.skipped?.includes(sourceId)) {
      plan.additions = plan.additions.filter((item) => !copies.includes(item))
      return
    }
    for (const copy of copies) {
      // A spare entry that holds the chosen recording is used, not added again.
      const spare = plan.unmatchedDestination.findIndex((track) => track.id === copy.target?.id)
      if (spare < 0) break
      const [entry] = plan.unmatchedDestination.splice(spare, 1)
      const removal = plan.removals.findIndex(
        (track) => track.id === entry.id && track.entryId === entry.entryId,
      )
      if (removal >= 0) plan.removals.splice(removal, 1)
      plan.additions = plan.additions.filter((item) => item !== copy)
      plan.unchanged++
    }
    if (!plan.removals.length) delete plan.blocked
    return
  }
  let after = settled(pair, memory)
  // As in a check: a waiting track whose recording is in the playlist, as an
  // entry nobody has, takes that entry. It is its own from now on.
  // Each round gives one waiting track an entry, so there are never more
  // rounds than waiting tracks.
  for (let again = true, rounds = after.absent.length + 2; again && rounds > 0; rounds--) {
    again = false
    for (const track of after.absent) {
      const target = plan.additions.find((item) => item.source.id === track.id)?.target
      const spare = memory.destination.some(
        (entry, at) => entry.id === target?.id && !after.taken.has(at) && !after.hand.has(at),
      )
      if (!target || !spare) continue
      memory.links[track.id] = target.id
      const shared = sharedIn(memory)
      if (shared.delete(track.id)) setShared(memory, shared)
      after = settled(pair, memory)
      again = true
      break
    }
  }
  const rules = pair.eraCheck === false ? undefined : await readRules()
  const waited = new Set(before.absent)
  const additions: Match[] = []
  for (const track of after.absent) {
    // A copy of a track that is listed reads as the listed ones do.
    const listed = plan.additions.find((item) => item.source.id === track.id)
    if (listed) {
      additions.push({ ...listed, source: track })
      continue
    }
    // A track the check did not list: it had an entry, or shared one, and
    // the decision gave that to another track. What is known of it is the
    // recording it had. The next check searches for it.
    const at = waited.has(track) ? undefined : before.held.get(track)
    if (at === undefined) continue
    const { entryId: _entry, ...recording } = memory.destination[at]
    const match: Match = { source: track, target: recording, candidates: [recording] }
    if (rules && !rulesEmpty(rules)) {
      match.verdict = ruleVerdict(recording, rules)
      if (pair.accepted?.includes(recording.id)) match.verdict.accepted = true
    }
    additions.push(match)
  }
  plan.additions = inSourceOrder(additions, memory.source)
  sameForCopies(plan)
  plan.unchanged = Math.max(0, plan.unchanged + after.there - before.there)
  // An entry a copy took as its own is no longer left over, and one that
  // lost its track is.
  for (const at of after.taken) {
    if (before.taken.has(at)) continue
    const entry = memory.destination[at]
    const same = (track: Track) => track.id === entry.id && track.entryId === entry.entryId
    const left = plan.unmatchedDestination.findIndex(same)
    if (left >= 0) plan.unmatchedDestination.splice(left, 1)
    const removal = plan.removals.findIndex((track) => !track.replaced && same(track))
    if (removal >= 0) plan.removals.splice(removal, 1)
  }
  for (const at of before.taken) {
    if (after.taken.has(at)) continue
    const entry = memory.destination[at]
    plan.unmatchedDestination.push(entry)
    if (pair.mode !== 'mirror' || plan.removalsHeld) continue
    plan.removals.push({ ...entry, position: at })
    if (otherProvider(pair.source) === 'apple') plan.blocked = blockedText(pair, plan.removals)
  }
  if (!plan.removals.length) delete plan.blocked
}
/** What tells a check that the service copied to cannot make its removals. */
const blockedText = (pair: Pair, removals: Removal[]) =>
  `Apple Music does not let apps remove playlist tracks. Remove the listed tracks in Apple Music, then select Check now${pair.mode === 'mirror' && removals.some((track) => !track.replaced) ? ', or change this sync to additions only' : ''}.`

/**
 * The two playlists of `memory`, row by row. `skipped` are the tracks a
 * person left out of the sync (`Pair.skipped`): they are on one playlist
 * only, and no entry of the other is theirs.
 */
export function compare(memory: Memory, skipped: string[] = []): Comparison {
  // A source entry that was replaced, and waits to be removed by hand, is no
  // longer part of what the playlist should hold.
  const replaced = standingIn(memory)
  const source = memory.source.filter(
    (track) =>
      (!track.unavailable || track.title !== 'Unavailable track') &&
      !replaced.some((item) => isReplaced(item, 'source', track)),
  )
  // An old entry that is removed already is not shown.
  const destination = memory.destination.filter(
    (track) => !replaced.some((item) => isRemoved(item, 'destination', track)),
  )
  const wanted = source.filter((track) => !skipped.includes(track.id))
  // Nor is a destination entry that waits to be removed anyone's counterpart.
  const lined = align(
    wanted,
    destination,
    memory.links,
    waitingAt(replaced, 'destination', destination),
    sharedIn(memory),
  )
  const place = new Map(wanted.map((track, index) => [track, index]))
  const entryOf = (entries: Alignment['own']) =>
    source.map((track) => (place.has(track) ? entries[place.get(track)!] : undefined))
  const own = entryOf(lined.own)
  const also = entryOf(lined.also)
  const pairs = own
    .map((at, index) => ({ at, index }))
    .filter((item): item is { at: number; index: number } => item.at !== undefined)
  const moved = outOfSequence(pairs.map((item) => item.at))
  const movedSources = new Set(
    pairs.filter((_, index) => moved.has(index)).map((item) => item.index),
  )
  const rows: CompareRow[] = source.map((track, index) => {
    // A track that shares another track's entry is on both playlists too.
    const at = own[index] ?? also[index]
    return at === undefined
      ? { state: 'missing', source: track, sourcePosition: index + 1 }
      : {
          state: movedSources.has(index) ? 'moved' : 'same',
          source: track,
          destination: destination[at],
          sourcePosition: index + 1,
          destinationPosition: at + 1,
        }
  })
  const used = new Set(own)
  destination.forEach((track, at) => {
    if (!used.has(at))
      rows.push({ state: 'extra', destination: track, destinationPosition: at + 1 })
  })
  return {
    checkedAt: memory.checkedAt,
    rows,
    sourceCount: source.length,
    destinationCount: destination.length,
    moved: movedSources.size,
    missing: rows.filter((row) => row.state === 'missing').length,
    extra: rows.filter((row) => row.state === 'extra').length,
  }
}

/** An entry's recording, without its place in the playlist. */
function recordingOf({ entryId: _entry, ...recording }: Track): Track {
  return recording
}
/** The last reading of a playlist that had tracks. */
const lastHeld = (memory: Memory, side: 'source' | 'destination'): Track[] =>
  memory[side].length ? memory[side] : memory.before?.[side] || []
/** What the entry was at the last check, unless it was already unidentified then. */
const remembered = (track: Track, before: Track[]): Track | undefined =>
  track.entryId
    ? before.find((item) => item.entryId === track.entryId && item.title !== 'Unavailable track')
    : undefined
/**
 * A withdrawn entry under the identity it had. Services name a dead entry
 * differently ("Deleted video", no name at all), so one placeholder marks
 * every entry whose identity is unknown.
 */
const withdrawn = (track: Track, was: Track | undefined): Track =>
  was
    ? { ...was, entryId: track.entryId, unavailable: true }
    : { ...track, title: 'Unavailable track', artist: '' }
/** Where the recordings found for a problem track are kept in `Memory.searches`. */
const issueKey = (issue: Issue): string | undefined => {
  const wanted = issue.was || issue.now
  if (wanted) return `issue:${issue.side}:${wanted.id}`
  // A dead entry nobody can name is known by its place in the playlist.
  return issue.entryId ? `issue:${issue.side}:entry:${issue.entryId}` : undefined
}
type SavedSearch = NonNullable<Memory['searches']>[string]
const without = (tracks: Track[], id: string) => tracks.filter((track) => track.id !== id)
/** Whether an add was answered with "not found": for the recording, or for the whole playlist. */
const notFound = (error: unknown) => error instanceof ServiceError && error.status === 404
/** Whether the playlist can still be read. If so, what was not found is the recording. */
const stillThere = (provider: MusicProvider, playlistId: string) =>
  provider.tracks(playlistId).then(
    () => true,
    () => false,
  )
/**
 * Whether a saved search still stands. Where searching costs nothing, a
 * search that found nothing is made again after a day, as the catalogue may
 * have the recording by then. Not one for a replacement that was asked for.
 */
const searchFresh = (entry: SavedSearch | undefined, free = false) =>
  Boolean(entry) &&
  Date.now() - Date.parse(entry!.at) <
    (free && !entry!.listed && !entry!.candidates.length ? EMPTY_SEARCH_TTL : SEARCH_TTL)

const meaningfullyDifferent = (was: Track, now: Track) =>
  !sameTrack(was, now) || Boolean(was.album && now.album && was.album !== now.album)

/**
 * Read both playlists and work out what a sync would do, without writing.
 * Returns the plan and the memory to keep for the next check.
 */
export async function analyse(
  pair: Pair,
  source: MusicProvider,
  destination: MusicProvider,
  options: AnalyseOptions = {},
): Promise<{ plan: Plan; memory: Memory; verifierError?: string }> {
  const old = options.memory || emptyMemory()
  const rules = options.rules || DEFAULT_RULES
  const [sourceRaw, destinationRaw] = await Promise.all([
    source.tracks(pair.sourceId),
    destination.tracks(pair.destinationId),
  ])
  const issues: Issue[] = []
  let unidentified = 0
  // Unavailable entries the user chose to keep as they are. They are still
  // counted below, because they still affect which removals are safe.
  const kept = new Set(pair.accepted || [])
  // Entries a person replaced where the service cannot remove them. The
  // decision was made: they are not matched, not checked and not reported
  // again. On the destination they are listed as removals to make by hand.
  const replaced = standing(old, sourceRaw, destinationRaw)
  const awaitsRemoval = (side: Issue['side'], track: Track) =>
    replaced.some((item) => isReplaced(item, side, track))
  // Replacements this reading does not list yet (see `standing`). The new
  // recording is taken to be there: it is not added a second time, and its
  // counterpart is not listed for removal.
  const unlisted = lagging(replaced, sourceRaw, destinationRaw)
  // An entry the service withdrew keeps the identity it had at the last
  // check, so it still lines up with its counterpart and is never re-added
  // or mistaken for a removal.
  const restore = (tracks: Track[], before: Track[], side: Issue['side']) =>
    tracks.map((track, position) => {
      const was = remembered(track, before)
      if (awaitsRemoval(side, track)) return track.unavailable ? withdrawn(track, was) : track
      if (track.unavailable) {
        if (!track.entryId || !kept.has(keptEntry(side, track.entryId)))
          issues.push({
            id: randomUUID(),
            side,
            kind: 'unavailable',
            position,
            entryId: track.entryId,
            was,
            ...(was ? {} : { recordingId: track.id }),
            candidates: [],
          })
        if (!was && side === 'source') unidentified++
        return withdrawn(track, was)
      }
      if (was && !was.unavailable && was.id !== track.id && meaningfullyDifferent(was, track))
        issues.push({
          id: randomUUID(),
          side,
          kind: 'changed',
          position,
          entryId: track.entryId,
          was,
          now: track,
          candidates: [],
        })
      return track
    })
  const sourceTracks = restore(sourceRaw, lastHeld(old, 'source'), 'source')
  const destinationTracks = restore(destinationRaw, lastHeld(old, 'destination'), 'destination')

  const skipped = new Set(pair.skipped || [])
  const links = { ...old.links }
  const searches: NonNullable<Memory['searches']> = {}
  const searched = options.searched || {}
  const hand = waitingAt(replaced, 'destination', destinationTracks)
  const byHand = hand
    .map((at) => destinationTracks[at])
    .filter((track) => !replaced.some((item) => isRemoved(item, 'destination', track)))
  const additions: Plan['additions'] = []
  // Once the service's daily allowance is spent, the remaining tracks are
  // listed without candidates and searched for by a later check.
  let outOfSearches = false
  // A skipped track, an old entry that waits to be removed and an
  // unidentified dead entry (it cannot be searched for; it is reported only)
  // ask for nothing on the other playlist.
  const wanted = sourceTracks.filter(
    (track) =>
      !skipped.has(track.id) &&
      !awaitsRemoval('source', track) &&
      !(track.unavailable && track.title === 'Unavailable track'),
  )
  const shared = sharedIn(old)
  const { own, also } = align(wanted, destinationTracks, links, hand, shared)
  const taken = new Set<number>(own.filter((at): at is number => at !== undefined))
  /** Where an entry holding recording `id` is that is nobody's counterpart yet. */
  const spare = (id: string | undefined) =>
    destinationTracks.findIndex(
      (candidate, at) => candidate.id === id && !taken.has(at) && !hand.includes(at),
    )
  /** The recording `id` as the playlist that is copied to holds it, when it does. */
  const held = (id: string | undefined): Track | undefined => {
    const entry = destinationTracks.find(
      (candidate, at) => candidate.id === id && !candidate.unavailable && !hand.includes(at),
    )
    if (!entry) return undefined
    return recordingOf(entry)
  }
  /** The recording a person chose for `track`, unless the playlist has an entry of it that is no longer usable. */
  const picked = (track: Track): Track | undefined => {
    const choice = old.picked?.[track.id]
    return choice && !destinationTracks.some((entry) => entry.id === choice.id) ? choice : undefined
  }
  const arrives = arrivals(unlisted, wanted, links, shared)
  // Tracks that share an entry, or whose replacement is not listed yet, are
  // there as well.
  let unchanged = taken.size
  for (const [index, track] of wanted.entries()) {
    if (own[index] !== undefined) continue
    if (
      also[index] !== undefined ||
      unlisted.some((item) => item.side === 'destination' && item.by === links[track.id])
    ) {
      unchanged++
      continue
    }
    // Search results are kept for a week. A track still waiting for a
    // decision would otherwise cost a search on every scheduled check.
    // The same recording listed twice is searched for once: the second row
    // reuses what this check found for the first.
    const saved = old.searches?.[track.id]
    const cached = searchFresh(saved, destination.freeSearch) ? saved : searched[track.id]
    let candidates: Track[] = []
    let limited = false
    if (cached) candidates = cached.candidates
    // What a person chose needs no search.
    else if (outOfSearches) limited = !picked(track)
    else
      try {
        candidates = await destination.search(track)
        searched[track.id] = { at: new Date().toISOString(), candidates }
      } catch (error) {
        if (!(error instanceof QuotaError)) throw error
        limited = !picked(track)
      }
    if (limited) {
      outOfSearches = true
      additions.push({
        source: track,
        candidates: [],
        reason: 'Not searched yet: today’s search allowance is used up',
      })
      continue
    }
    const match = chooseMatch(track, candidates, rules, MAX_CANDIDATES)
    if (cached?.asked && !match.candidates.length) match.searched = true
    // A recording the user chose on an earlier check stays chosen. So does
    // one a search no longer returns while the playlist still holds it: a
    // further copy of the track gets the recording the first copy has, not
    // whatever the search ranks first today.
    const chosen =
      match.candidates.find((candidate) => candidate.id === links[track.id]) ||
      held(links[track.id]) ||
      picked(track)
    if (chosen) {
      if (!match.candidates.includes(chosen))
        match.candidates = [chosen, ...match.candidates].slice(0, MAX_CANDIDATES)
      match.target = chosen
      delete match.reason
    }
    const at = match.target ? spare(match.target.id) : -1
    if (at >= 0) {
      // The recording is already there, under a name the comparison did not
      // recognise. It is this track's own entry from now on.
      links[track.id] = match.target!.id
      shared.delete(track.id)
      taken.add(at)
      unchanged++
    } else if (arrives(track)) {
      unchanged++
    } else {
      additions.push(match)
      const search = cached || searched[track.id]
      if (search) searches[track.id] = search
    }
  }
  // What a late replacement on the playlist copied from belongs with stays: the
  // recording it is linked to, or else the entry it is paired with by name.
  for (const item of unlisted)
    if (item.side === 'source') {
      const linked = spare(links[item.by])
      const at =
        linked < 0 && item.recording
          ? align([item.recording], destinationTracks, {}, [...taken, ...hand]).own[0]
          : linked
      if (at !== undefined && at >= 0) taken.add(at)
    }
  const remaining = destinationTracks.filter((_, at) => !taken.has(at) && !hand.includes(at))

  // --- Library rules -----------------------------------------------------
  // Verdicts given under other rules say nothing about these.
  const key = rulesKey(rules)
  const verdicts = old.rulesKey === key ? { ...old.verdicts } : {}
  let verifierError: string | undefined
  const audited = pair.eraCheck !== false && !rulesEmpty(rules)
  if (audited) {
    const accepted = new Set(pair.accepted || [])
    for (const match of additions)
      if (match.target) {
        match.verdict = ruleVerdict(match.target, rules)
        if (accepted.has(match.target.id)) match.verdict.accepted = true
      }
    const flagged = new Set(
      issues.filter((issue) => issue.entryId).map((issue) => `${issue.side}:${issue.entryId}`),
    )
    const audit: Array<{ side: Issue['side']; track: Track; position: number }> = []
    for (const [side, tracks] of [
      ['source', sourceTracks],
      ['destination', destinationTracks],
    ] as const)
      tracks.forEach((track, position) => {
        if (
          !track.unavailable &&
          !awaitsRemoval(side, track) &&
          !accepted.has(track.id) &&
          !flagged.has(`${side}:${track.entryId}`)
        )
          audit.push({ side, track, position })
      })
    if (options.ai?.enabled) {
      const verify = options.verify || verifyTracks
      try {
        // Additions first: they are about to be written. Then playlist
        // entries the model has not seen yet, within the budget.
        const pending = additions.filter((match) => match.target)
        const fresh = audit.filter((item) => !verdicts[`${item.side}:${item.track.id}`])
        const budget = Math.max(0, MODEL_BUDGET - pending.length)
        const asked = fresh.slice(0, budget)
        const results = await verify(
          [
            ...pending
              .slice(0, MODEL_BUDGET)
              .map((match) => ({ track: match.target!, candidates: match.candidates })),
            ...asked.map((item) => ({ track: item.track, candidates: [] })),
          ],
          options.ai,
          rules,
        )
        pending.slice(0, MODEL_BUDGET).forEach((match, index) => {
          const result = results[index]
          if (!result) return
          const { pick, ...verdict } = result
          const better = pick === undefined ? undefined : match.candidates[pick]
          // A recording a person chose, or chose to keep, stays. The model's
          // doubt about it is still shown as the verdict.
          const decided =
            links[match.source.id] === match.target!.id || accepted.has(match.target!.id)
          // The model may only move the choice to a candidate the service
          // returned, and only to one the rules do not object to.
          if (
            !decided &&
            verdict.status === 'suspect' &&
            better &&
            better.id !== match.target!.id &&
            // It must also be the same song by the built-in comparison: a
            // title can carry text written to steer the model.
            // Another release has another recording code, so names decide.
            scoreReplacement(match.source, match.source.title, better) >= 0.9 &&
            ruleVerdict(better, rules).status === 'clean'
          ) {
            match.target = better
            match.pickedByModel = true
            match.verdict = { ...verdict, status: 'verified', issues: [] }
          } else
            match.verdict = {
              ...overruled(match.target!, verdict, rules),
              accepted: accepted.has(match.target!.id) || undefined,
            }
        })
        asked.forEach((item, index) => {
          const result = results[Math.min(pending.length, MODEL_BUDGET) + index]
          if (!result) return
          const { pick: _pick, ...verdict } = result
          verdicts[`${item.side}:${item.track.id}`] = overruled(item.track, verdict, rules)
        })
      } catch (error) {
        verifierError =
          error instanceof Error ? error.message : 'The decision model could not be reached.'
      }
    }
    for (const item of audit) {
      const verdict: Verdict =
        verdicts[`${item.side}:${item.track.id}`] || ruleVerdict(item.track, rules)
      if (verdict.status === 'suspect')
        issues.push({
          id: randomUUID(),
          side: item.side,
          kind: 'not-original',
          position: item.position,
          entryId: item.track.entryId,
          now: item.track,
          verdict,
          candidates: [],
        })
    }
  }
  // Recordings found for a problem track are kept for a week, like other
  // searches: a later check lists them again without searching, and names
  // the one today's rules would use. Where searching costs nothing, a
  // flagged entry that has none is looked up now, so a person only has to
  // approve the replacement.
  const lookups: Issue[] = []
  let looked = 0
  for (const issue of issues) {
    const cacheKey = issueKey(issue)
    if (!cacheKey) continue
    const saved = old.searches?.[cacheKey]
    const provider = issue.side === 'source' ? source : destination
    let entry = searchFresh(saved, provider.freeSearch) ? saved : searched[cacheKey]
    if (!entry) {
      if (issue.kind !== 'not-original' || !provider.freeSearch || looked >= SUGGEST_BUDGET)
        continue
      looked++
      try {
        entry = {
          at: new Date().toISOString(),
          candidates: await provider.search(issue.now!, { album: issue.verdict?.originalAlbum }),
        }
      } catch {
        // A suggestion is a convenience. The entry is still listed, and Find
        // replacements searches again on request.
        continue
      }
    }
    searches[cacheKey] = searched[cacheKey] = entry
    // What a person was shown stays as it was listed; what the service
    // answered is put in order.
    if (entry.listed) rankReplacements(issue, [], rules, entry.candidates)
    else rankReplacements(issue, entry.candidates, rules)
    // The model is asked about a track it can be told the name of.
    if (issue.was || issue.now) lookups.push(issue)
  }
  if (audited && options.ai?.enabled && !verifierError)
    await modelSuggest(
      lookups.filter((issue) => issue.candidates.length),
      options.ai,
      rules,
      options.verify,
    )

  // An unidentified dead source entry may be the counterpart of a
  // destination track, so nothing is removed while one exists.
  const removalsHeld = pair.mode === 'mirror' && unidentified > 0 && remaining.length > 0
  // The old entry of a replacement is a removal the person asked for, so it
  // is listed whatever the mode, and is never held back.
  // Each says where it is in the playlist and why it is listed, so that two
  // copies of one song can be told apart.
  const listed = (track: Track, replacedByPerson: boolean): Removal => ({
    ...track,
    position: destinationTracks.indexOf(track),
    ...(replacedByPerson ? { replaced: true as const } : {}),
  })
  const removals: Removal[] = [
    ...byHand.map((track) => listed(track, true)),
    ...(pair.mode === 'mirror' && !removalsHeld ? remaining : []).map((track) =>
      listed(track, false),
    ),
  ]
  const live = sourceTracks.filter(
    (track) =>
      !(track.unavailable && track.title === 'Unavailable track') &&
      !awaitsRemoval('source', track),
  )
  const order = align(live, destinationTracks, links, hand, shared).own.filter(
    (at): at is number => at !== undefined,
  )
  // A share lasts as long as the shared entry does, also while its track is
  // away from the leading playlist: on its return it is not added again.
  const stillShared = [...shared].filter(
    (id) =>
      destinationTracks.some((candidate, at) => candidate.id === links[id] && !hand.includes(at)) ||
      unlisted.some((item) => item.side === 'destination' && item.by === links[id]),
  )
  /** What a playlist that reads as empty now held before. */
  const before = {
    source: sourceRaw.length ? [] : lastHeld(old, 'source'),
    destination: destinationRaw.length ? [] : lastHeld(old, 'destination'),
  }
  const emptied = before.destination.length > 0
  const plan: Plan = {
    id: randomUUID(),
    pairId: pair.id,
    createdAt: new Date().toISOString(),
    sourceHash: fingerprint(sourceRaw),
    destinationHash: fingerprint(destinationRaw),
    additions,
    removals,
    unmatchedDestination: [...remaining],
    unchanged,
    issues,
    outOfOrder: outOfSequence(order).size,
    removalsHeld: removalsHeld || undefined,
    emptied: emptied || undefined,
    sourceEmptied: before.source.length > 0 || undefined,
    verifierError,
    state: 'pending',
    blocked: removals.length && !destination.canRemove ? blockedText(pair, removals) : undefined,
  }
  // The decision model answers for each copy of a track by itself, and its
  // budget may end between two of them: a copy it answered for leads.
  // Its doubt about one copy goes before its approval of another, whichever
  // comes first, so that the copies wait for a person together.
  const heard = new Map<string, Match>()
  for (const match of plan.additions) {
    if (match.verdict?.by !== 'model') continue
    const lead = heard.get(match.source.id)
    if (!lead || (lead.verdict?.status === 'verified' && match.verdict.status !== 'verified'))
      heard.set(match.source.id, match)
  }
  for (const lead of heard.values()) sameForCopies(plan, lead.source.id, lead)
  sameForCopies(plan)
  // What a person replaced is kept while its playlist reads as empty: the
  // entries can be back at the next check.
  const decided = cleanReplaced(old.replaced).filter(
    (item) =>
      before[item.side].length > 0 ||
      replaced.some(
        (it) =>
          it.side === item.side &&
          it.id === item.id &&
          it.entryId === item.entryId &&
          it.by === item.by,
      ),
  )
  const memory: Memory = {
    checkedAt: plan.createdAt,
    source: sourceTracks,
    destination: destinationTracks,
    links,
    verdicts,
    rulesKey: key,
    // A playlist that reads as empty asks for no recording. What was found is
    // still needed when its tracks are back.
    searches:
      before.source.length || before.destination.length
        ? { ...old.searches, ...searches }
        : searches,
    // What a person decided about entries that are gone only because the
    // whole playlist reads as empty is kept: they can be back at the next check.
    replaced: decided.length ? decided : undefined,
    shared: emptied ? old.shared : stillShared.length ? stillShared : undefined,
  }
  // A choice the playlist shows as withdrawn is over: it cannot be added again.
  setPicked(
    memory,
    Object.fromEntries(
      Object.entries(old.picked || {}).filter(
        ([, choice]) =>
          !destinationTracks.some((track) => track.unavailable && track.id === choice.id),
      ),
    ),
  )
  setBefore(memory, before)
  return { plan, verifierError, memory }
}
/**
 * The decision model's verdict, held against what the built-in checks found.
 * A blocked word is a fact, so the model cannot clear it, and its own doubt
 * never hides one. Anything else it clears is recorded, so the recording still waits for a person when a pair
 * applies changes on its own.
 */
function overruled(track: Track, verdict: Verdict, rules: Rules): Verdict {
  const blocked = blockedIssues(track, rules)
  if (verdict.status === 'suspect') {
    // The model's doubt is shown beside what the built-in checks found, not
    // in place of it: a blocked word first, as it is a fact.
    const shown = new Map<string, string>()
    for (const issue of [...blocked, ...verdict.issues, ...ruleVerdict(track, rules).issues])
      if (!shown.has(issue.trim().toLowerCase())) shown.set(issue.trim().toLowerCase(), issue)
    return { ...verdict, issues: [...shown.values()] }
  }
  if (verdict.status !== 'verified') return verdict
  if (blocked.length) return { ...verdict, status: 'suspect', by: 'rules', issues: blocked }
  const flagged = ruleVerdict(track, rules).issues
  return flagged.length ? { ...verdict, cleared: flagged } : verdict
}
/** Order the recordings found for a flagged entry, and name the one the checks would use. */
function rankReplacements(issue: Issue, found: Track[], rules: Rules, keep: Track[] = []): void {
  const wanted = issue.was || issue.now
  // The entry's own recording is no replacement for it: the one it holds
  // now, or the one the service withdrew, also where nobody can name it.
  const own = new Set([
    issue.now?.id,
    issue.kind === 'unavailable' ? issue.was?.id : undefined,
    issue.recordingId,
  ])
  const pool = [...new Map([...keep, ...found].map((track) => [track.id, track])).values()].filter(
    (track) => !own.has(track.id),
  )
  if (!wanted) {
    // Nothing to rank against: the recordings are listed as they were found.
    issue.candidates = pool.slice(0, MAX_CANDIDATES)
    issue.searched = true
    return
  }
  // The entry may be flagged for being "(Live)" or a remix. Its replacement
  // then carries the plain title, and is by definition another recording.
  const plain = plainTitle(wanted.title)
  const score = (source: Track, candidate: Track) => scoreReplacement(source, plain, candidate)
  const match = chooseMatch(wanted, pool, rules, MAX_CANDIDATES, score)
  // What a person searched for stays listed, even where it ranks low.
  const kept = keep.filter((track) => !own.has(track.id))
  issue.candidates = [
    ...new Map([...kept, ...match.candidates].map((track) => [track.id, track])).values(),
  ].slice(0, MAX_CANDIDATES)
  issue.searched = true
  const suggested =
    match.target ||
    // Several recordings pass: the first is the earliest release that the
    // checks do not object to.
    match.candidates.find(
      (track) => score(wanted, track) >= 0.9 && ruleVerdict(track, rules).status === 'clean',
    )
  issue.suggestedId =
    suggested && ruleVerdict(suggested, rules).status === 'clean' ? suggested.id : undefined
}
/**
 * Ask the decision model which candidate should replace each entry. It can
 * only point at a recording the service returned and the checks accept, and
 * its answer is a suggestion: nothing is replaced until a person approves.
 */
async function modelSuggest(
  issues: Issue[],
  ai: AiConfig,
  rules: Rules,
  verify: typeof verifyTracks = verifyTracks,
): Promise<void> {
  if (!issues.length) return
  try {
    const results = await verify(
      issues.map((issue) => ({ track: (issue.now || issue.was)!, candidates: issue.candidates })),
      ai,
      rules,
    )
    issues.forEach((issue, index) => {
      const pick = results[index]?.pick
      const chosen = pick === undefined ? undefined : issue.candidates[pick]
      if (chosen && ruleVerdict(chosen, rules).status === 'clean') {
        issue.suggestedId = chosen.id
        issue.candidates = [chosen, ...issue.candidates.filter((track) => track !== chosen)]
      }
    })
  } catch {
    // The suggestion from the built-in checks stands.
  }
}
export async function buildPlan(
  pair: Pair,
  source: MusicProvider,
  destination: MusicProvider,
  options: AnalyseOptions = {},
): Promise<Plan> {
  return (await analyse(pair, source, destination, options)).plan
}

const hasChanges = (plan: Plan) => plan.additions.length + plan.removals.length > 0
const log = (state: BridgeState, pair: Pair, message: string, status: 'success' | 'error') => {
  state.events.unshift({
    id: randomUUID(),
    pairId: pair.id,
    name: pair.name,
    at: new Date().toISOString(),
    message,
    status,
  })
  state.events = state.events.slice(0, 100)
}
/** Tell the downloader about a playlist it mirrors. Never fails a sync. */
async function nudgeDownloader(pair: Pair): Promise<void> {
  if (!pair.downloadUrl) return
  try {
    await requestSync([pair.downloadUrl])
  } catch {
    // The downloader also runs on its own schedule.
  }
}

async function check(state: BridgeState, pair: Pair, factory: ProviderFactory): Promise<Plan> {
  // Each search costs part of a daily allowance on YouTube Music, so the
  // ones a failed check made are kept for the next check.
  const searched: NonNullable<Memory['searches']> = {}
  try {
    const memory = await readMemory(pair.id)
    const result = await analyse(
      pair,
      await factory(pair.source),
      await factory(otherProvider(pair.source)),
      { memory, ai: await readAi(), rules: await readRules(), searched },
    )
    state.plans = [...state.plans.filter((p) => p.pairId !== pair.id), result.plan]
    pair.checkedAt = result.plan.createdAt
    delete pair.error
    delete pair.stale
    // A pair made before covers were kept, or whose playlist has none of its own.
    pair.trackCount = heldBySource(result.memory)
    pair.artwork ??= firstArtwork(result.memory.source) || firstArtwork(result.memory.destination)
    await saveMemory(pair.id, result.memory)
    await saveState(state)
    // The Apple side is what the downloader mirrors; tell it when that moved.
    const appleBefore = pair.source === 'apple' ? memory.source : memory.destination
    const appleNow = pair.source === 'apple' ? result.memory.source : result.memory.destination
    if (memory.checkedAt && fingerprint(appleBefore) !== fingerprint(appleNow))
      await nudgeDownloader(pair)
    return result.plan
  } catch (error) {
    pair.checkedAt = new Date().toISOString()
    pair.error = explain(
      error,
      'The playlists could not be checked. Select Check now to try again.',
    )
    // An old preview must not remain actionable after a failed check.
    state.plans = state.plans.filter((p) => p.pairId !== pair.id)
    await saveState(state)
    await keepSearches(pair.id, searched)
    throw error
  }
}
/** Add searches to a pair's memory. Never fails: the check's own error is what matters. */
async function keepSearches(
  pairId: string,
  searched: NonNullable<Memory['searches']>,
): Promise<void> {
  if (!Object.keys(searched).length) return
  try {
    const memory = await readMemory(pairId)
    memory.searches = { ...memory.searches, ...searched }
    await saveMemory(pairId, memory)
  } catch {
    // The searches are a saving, not a result. The next check makes them again.
  }
}
export async function previewPair(
  id: string,
  factory: ProviderFactory = providerFor,
): Promise<Plan> {
  return locked(async () => {
    const state = await readState()
    const pair = state.pairs.find((p) => p.id === id)
    if (!pair) throw new Error('That pair no longer exists. Reload the page.')
    return check(state, pair, factory)
  }, id)
}

/** Load a pending plan and its pair, or explain why it cannot be edited. */
function pending(state: BridgeState, planId: string): { plan: Plan; pair: Pair } {
  const plan = state.plans.find((p) => p.id === planId)
  const pair = state.pairs.find((p) => p.id === plan?.pairId)
  if (!plan || !pair || plan.state !== 'pending')
    throw new Refusal('These changes are out of date. Select Check now, then try again.')
  return { plan, pair }
}
/** `additions` in the order their tracks have on the leading playlist. */
function inSourceOrder(additions: Match[], source: Track[]): Match[] {
  const used = new Set<number>()
  const placeOf = (track: Track) => {
    const fits = (item: Track, at: number) =>
      !used.has(at) && item.id === track.id && item.entryId === track.entryId
    const at = source.findIndex(fits)
    if (at >= 0) used.add(at)
    return at < 0 ? source.length : at
  }
  return additions
    .map((match) => ({ match, at: placeOf(match.source) }))
    .sort((a, b) => a.at - b.at)
    .map((item) => item.match)
}
const addition = (plan: Plan, sourceId: string, index?: number) => {
  const at =
    index !== undefined && plan.additions[index]?.source.id === sourceId
      ? index
      : plan.additions.findIndex((m) => m.source.id === sourceId)
  if (at < 0)
    throw new Refusal(
      'That track is no longer among the changes. Select Check now to see the current list.',
    )
  return at
}

/** Choose (or change) the recording an addition will use. */
export async function resolveMatch(
  planId: string,
  sourceId: string,
  targetId: string,
  index?: number,
): Promise<Plan> {
  return locked(async () => {
    const state = await readState()
    const { plan, pair } = pending(state, planId)
    const match = plan.additions[addition(plan, sourceId, index)]
    const target = match.candidates.find((candidate) => candidate.id === targetId)
    if (!target) throw new Refusal('Choose a recording from the search results.')
    match.target = target
    delete match.reason
    delete match.pickedByModel
    // A person's choice replaces any earlier verdict; the rules still apply
    // to the new recording, and choosing it does not accept a flagged one.
    // One the person chose to keep before is still kept, as a check has it.
    if (pair.eraCheck === false) delete match.verdict
    else {
      match.verdict = ruleVerdict(target, await readRules())
      if (pair.accepted?.includes(target.id)) match.verdict.accepted = true
    }
    // The choice is remembered for the recording, so it holds for every copy
    // of it that waits to be added.
    sameForCopies(plan, sourceId, match)
    const memory = await readMemory(pair.id)
    const before = settled(pair, memory)
    const shared = sharedIn(memory)
    shared.delete(sourceId)
    memory.links[sourceId] = targetId
    setPicked(memory, { ...memory.picked, [sourceId]: recordingOf(target) })
    if (!plan.unmatchedDestination.some((track) => track.id === targetId)) {
      // The recording is in the playlist as another track's counterpart.
      // Choosing it means "use the one that is there", as for a replacement:
      // the two tracks share the entry. An old entry that waits to be removed
      // by hand is not a recording to use, and an entry that a copy of this
      // very track has is not another track's: a further copy is added.
      const waiting = standingIn(memory)
      const mine = new Set(
        [...before.entry].flatMap(([track, at]) => (track.id === sourceId ? [at] : [])),
      )
      const there = memory.destination.some(
        (track, at) =>
          track.id === targetId &&
          !mine.has(at) &&
          !waiting.some((item) => isReplaced(item, 'destination', track)),
      )
      if (there) shared.add(sourceId)
    }
    setShared(memory, shared)
    await settle(plan, pair, memory, before, sourceId)
    await saveMemory(pair.id, memory)
    // Changing a recording invalidates any previously displayed approval token.
    plan.id = randomUUID()
    await saveState(state)
    return plan
  })
}
/** Keep a flagged recording anyway. */
export async function acceptMatch(planId: string, sourceId: string, index?: number): Promise<Plan> {
  return locked(async () => {
    const state = await readState()
    const { plan, pair } = pending(state, planId)
    const match = plan.additions[addition(plan, sourceId, index)]
    if (!match.target || !match.verdict)
      throw new Refusal('Choose a recording before accepting it.')
    pair.accepted = [...new Set([...(pair.accepted || []), match.target.id])]
    // Kept is remembered for the recording, so it holds for every track that
    // waits to be added as that recording, as the next check has it.
    for (const item of plan.additions)
      if (item.target?.id === match.target.id && item.verdict) item.verdict.accepted = true
    sameForCopies(plan, sourceId, match)
    plan.id = randomUUID()
    await saveState(state)
    return plan
  })
}
/** Leave a source track out of this pair, now and on later checks. */
export async function skipMatch(planId: string, sourceId: string, index?: number): Promise<Plan> {
  return locked(async () => {
    const state = await readState()
    const { plan, pair } = pending(state, planId)
    addition(plan, sourceId, index)
    // Left out is remembered for the recording: no copy of it is added, and
    // a copy that has an entry no longer stands for it.
    const memory = await readMemory(pair.id)
    const before = settled(pair, memory)
    pair.skipped = [...new Set([...(pair.skipped || []), sourceId])]
    await settle(plan, pair, memory, before, sourceId)
    await saveMemory(pair.id, memory)
    plan.id = randomUUID()
    await saveState(state)
    return plan
  })
}

const issueOf = (plan: Plan, issueId: string): Issue => {
  const issue = plan.issues?.find((item) => item.id === issueId)
  if (!issue)
    throw new Refusal('That problem is no longer listed. Select Check now to see the current list.')
  return issue
}
/**
 * Where the entry of `issue` is in `tracks` now, or -1 when it is not there.
 * An entry with nothing to tell it by is taken at the place the check saw it.
 */
function entryAt(issue: Issue, tracks: Track[]): number {
  const known = Boolean(issue.entryId || issue.now)
  const fits = (track: Track | undefined) =>
    Boolean(track) &&
    (issue.entryId ? track!.entryId === issue.entryId : !issue.now || track!.id === issue.now.id)
  if (fits(tracks[issue.position])) return issue.position
  return known ? tracks.findIndex(fits) : -1
}
const sideOf = (pair: Pair, side: Issue['side']) =>
  side === 'source'
    ? { provider: pair.source, playlistId: pair.sourceId }
    : { provider: otherProvider(pair.source), playlistId: pair.destinationId }

const cleanQuery = (query: string | undefined) =>
  (query || '').replace(/\s+/g, ' ').trim().slice(0, 200)

/**
 * Search the affected service for recordings that could replace an entry.
 * With `query`, the search is for those words; what was found before stays
 * listed. Without, it is the widest search for the entry itself.
 */
export async function findReplacements(
  planId: string,
  issueId: string,
  factory: ProviderFactory = providerFor,
  query?: string,
): Promise<Plan> {
  return locked(async () => {
    const state = await readState()
    const { plan, pair } = pending(state, planId)
    const issue = issueOf(plan, issueId)
    const wanted = issue.was || issue.now
    const words = cleanQuery(query)
    if (!wanted && !words)
      throw new Refusal(
        'This track was already unavailable at the first check, so its title is unknown. Select Search to find it by name, or replace it in the service’s own app.',
      )
    const provider = await factory(sideOf(pair, issue.side).provider)
    const rules = await readRules()
    const found = words
      ? await provider.searchText(words)
      : await provider.search(wanted!, { album: issue.verdict?.originalAlbum, deep: true })
    rankReplacements(issue, words ? [] : found, rules, words ? [...found, ...issue.candidates] : [])
    // The search is kept for the checks that follow: a replacement of
    // another entry makes one, and must not cost this entry its search.
    const cacheKey = issueKey(issue)
    if (cacheKey)
      await keepSearches(pair.id, {
        [cacheKey]: { at: new Date().toISOString(), candidates: issue.candidates, listed: true },
      })
    const ai = await readAi()
    if (ai.enabled && wanted && issue.candidates.length) await modelSuggest([issue], ai, rules)
    // The candidates changed, so an id read before the search is out of date,
    // as after searchMatch.
    plan.id = randomUUID()
    await saveState(state)
    return plan
  })
}
/** Why a track to add has no recording, by the recordings listed for it. */
const waitingReason = (match: Match, rules: Rules) =>
  chooseMatch(match.source, match.candidates, rules).reason ?? 'No clear match'
/**
 * Search again for the recording an addition should use: for words a person
 * typed, or with the wider search when there are none. The results join the
 * ones already listed, and the chosen recording is left as it is.
 */
export async function searchMatch(
  planId: string,
  sourceId: string,
  index: number | undefined,
  query: string | undefined,
  factory: ProviderFactory = providerFor,
): Promise<Plan> {
  return locked(async () => {
    const state = await readState()
    const { plan, pair } = pending(state, planId)
    const match = plan.additions[addition(plan, sourceId, index)]
    const provider = await factory(otherProvider(pair.source))
    const rules = await readRules()
    const words = cleanQuery(query)
    const found = words
      ? await provider.searchText(words)
      : await provider.search(match.source, {
          album: match.verdict?.originalAlbum,
          deep: true,
        })
    const ranked = chooseMatch(match.source, found, rules, MAX_CANDIDATES)
    const merged = [
      ...new Map(
        // Typed words say what the person wants, so those results lead. A
        // wider search of the same track is ranked with what was there.
        (words
          ? [...found, ...match.candidates]
          : chooseMatch(match.source, [...match.candidates, ...found], rules, MAX_CANDIDATES)
              .candidates
        ).map((track) => [track.id, track]),
      ).values(),
    ]
    // The chosen recording is never searched out of the list.
    const kept = match.target && !merged.slice(0, MAX_CANDIDATES).includes(match.target)
    match.candidates = kept
      ? [match.target!, ...merged.filter((track) => track.id !== match.target!.id)].slice(
          0,
          MAX_CANDIDATES,
        )
      : merged.slice(0, MAX_CANDIDATES)
    if (!match.target && ranked.target && pair.eraCheck !== false) {
      match.target = ranked.target
      match.verdict = ruleVerdict(ranked.target, rules)
      delete match.reason
    } else if (!match.target && ranked.target) {
      match.target = ranked.target
      delete match.reason
    } else if (!match.target) match.reason = waitingReason(match, rules)
    if (match.candidates.length) delete match.searched
    else match.searched = true
    // What was found is kept for the recording, so every copy lists it.
    sameForCopies(plan, sourceId, match)
    const memory = await readMemory(pair.id)
    memory.searches = {
      ...memory.searches,
      [match.source.id]: {
        at: new Date().toISOString(),
        candidates: match.candidates,
        asked: true,
      },
    }
    await saveMemory(pair.id, memory)
    plan.id = randomUUID()
    await saveState(state)
    return plan
  })
}
/** How a kept unavailable entry is remembered: by its place in the playlist, as it has no recording. */
const keptEntry = (side: Issue['side'], entryId: string) => `entry:${side}:${entryId}`
/** Stop reporting a playlist entry the user wants to keep as it is. */
export async function keepIssue(planId: string, issueId: string): Promise<Plan> {
  return locked(async () => {
    const state = await readState()
    const { plan, pair } = pending(state, planId)
    const issue = issueOf(plan, issueId)
    const remembered = issue.now?.id || (issue.entryId ? keptEntry(issue.side, issue.entryId) : '')
    if (remembered) pair.accepted = [...new Set([...(pair.accepted || []), remembered])]
    plan.issues = plan.issues?.filter((item) => item !== issue)
    // Like every other decision: the list that was approved has changed.
    plan.id = randomUUID()
    await saveState(state)
    return plan
  })
}
export interface RepairResult {
  /** The new preview. Absent when the check after the replacement failed. */
  plan?: Plan
  /** The playlist the entry is in: the one copied from, or the one copied to. */
  side: Issue['side']
  /** The service cannot remove entries, so the old one is still there. */
  manualRemoval: boolean
  /**
   * The chosen recording was already in the playlist, so nothing was added:
   * that entry is used, and the old one goes.
   */
  keptExisting?: true
  /** The entry was replaced, but the check that follows did not finish. */
  recheckFailed?: true
  /** What to tell the person when `recheckFailed` is set. */
  message?: string
}
/**
 * Replace a playlist entry with the chosen recording, then check the pair
 * again so the preview reflects the playlist as it now is.
 *
 * A recording that is already in that playlist is not added a second time.
 * Choosing it means "use the one that is there": the old entry goes, and
 * whatever it was matched to is matched to the entry that stays.
 */
export async function repairIssue(
  planId: string,
  issueId: string,
  targetId: string,
  factory: ProviderFactory = providerFor,
): Promise<RepairResult> {
  return locked(async () => {
    const state = await readState()
    const { plan, pair } = pending(state, planId)
    const issue = issueOf(plan, issueId)
    const target = issue.candidates.find((candidate) => candidate.id === targetId)
    if (!target) throw new Refusal('Choose a replacement from the search results.')
    const { provider: service, playlistId } = sideOf(pair, issue.side)
    const provider = await factory(service)
    const current = await provider.tracks(playlistId)
    const expected = issue.side === 'source' ? plan.sourceHash : plan.destinationHash
    if (fingerprint(current) !== expected)
      throw new Refusal(
        'The playlist has changed since the last check. Select Check now, then try again.',
      )
    // The entry is found again by what it is, not only by where it was: an
    // apply since the check may have moved it.
    const position = entryAt(issue, current)
    if (position < 0)
      throw new Refusal(
        'The playlist has changed since the last check. Select Check now, then try again.',
      )
    const old = current[position]
    // Other entries that already hold the chosen recording. One that itself
    // waits to be removed by hand is not a recording to keep.
    const waiting = cleanReplaced((await readMemory(pair.id)).replaced)
    const copies = current
      .map((track, at) => ({ track, at }))
      .filter((item) => item.at !== position && item.track.id === target.id)
      // One that is removed, and only still listed, is not there to use.
      .filter((item) => !waiting.some((record) => isRemoved(record, issue.side, item.track)))
    const existing = copies.find(
      (item) => !waiting.some((record) => isReplaced(record, issue.side, item.track)),
    )
    if (copies.length && !existing)
      throw new Refusal(
        'That recording is an entry that was already replaced and is still in the playlist. Choose another recording. Nothing was done.',
      )
    // Adding the recording the entry already holds would only make a second copy.
    if (!existing && old?.id === target.id)
      throw new Refusal(
        'That recording is the entry being replaced. Choose another recording. Nothing was done.',
      )
    const name = (issue.was || issue.now)?.title
    let added = false
    try {
      // Add before removing: a failed add must not cost the playlist a track.
      if (!existing) await provider.add(playlistId, target, position)
      added = true
      if (provider.canRemove && old) await provider.remove(playlistId, old)
    } catch (error) {
      let reason = explain(error, 'The service did not answer.')
      if (!added && notFound(error) && (await stillThere(provider, playlistId))) {
        reason = `${providerName(service)} no longer has that recording, so the playlist was not changed.${issue.candidates.length > 1 ? ' Choose another recording, or search for one.' : ''}`
        const rules = await readRules()
        const memory = await readMemory(pair.id)
        forget(plan, memory, issue.side, target, providerName(service), rules)
        await saveMemory(pair.id, memory)
        plan.id = randomUUID()
      }
      let message = `Could not replace “${name || 'the track'}”. ${reason}`
      if (added) {
        // Half done. The old entry counts as replaced from here on, as one the
        // service cannot remove does: otherwise the next check would take the
        // new recording for a track of its own and add it to the other playlist.
        await rememberReplacement(pair, issue, position, old, target, true, existing?.at).catch(
          () => {},
        )
        const byHand = issue.side === 'source' && !notFound(error)
        const remove = `Remove the old track yourself in ${providerName(service)}`
        // The check comes last: after it, the old track is not named again.
        const steps = reason.includes('Check now')
          ? `${byHand ? `${remove}. ` : ''}${reason}`
          : `${reason} ${byHand ? `${remove}, then select Check now.` : 'Select Check now to see the remaining changes.'}`
        message = `The new recording ${existing ? 'is already in the playlist' : 'was added'}, but “${name || 'the old track'}” could not be removed. ${steps}`
      }
      log(state, pair, message, 'error')
      await saveState(state)
      throw new Error(message)
    }
    const manualRemoval = !provider.canRemove
    log(
      state,
      pair,
      existing
        ? `Kept the recording of “${name || 'an unavailable track'}” that was already in the playlist${manualRemoval ? '. Remove the old track yourself in Apple Music.' : ' and removed the old one.'}`
        : `Replaced “${name || 'an unavailable track'}” with the ${target.album ? `“${target.album}” ` : ''}recording.${manualRemoval ? ' Remove the old track in Apple Music.' : ''}`,
      'success',
    )
    try {
      await rememberReplacement(pair, issue, position, old, target, manualRemoval, existing?.at)
    } catch {
      // The playlist was changed; what is remembered about it is a help for
      // the next check, and must not turn the replacement into a failure.
    }
    const keptExisting = existing ? (true as const) : undefined
    try {
      return {
        plan: await check(state, pair, factory),
        side: issue.side,
        manualRemoval,
        keptExisting,
      }
    } catch (error) {
      // The playlist was changed. Failing here would tell the person, or an
      // agent, that it was not, and invite a second replacement.
      const done = existing
        ? `The recording already in the playlist was kept${manualRemoval ? '' : ' and the old track was removed'}`
        : 'The track was replaced'
      return {
        side: issue.side,
        manualRemoval,
        keptExisting,
        recheckFailed: true,
        message: `${done}, but the playlists could not be checked again afterwards. ${explain(error, 'The service did not answer.')}${manualRemoval ? ' Remove the old track in Apple Music.' : ''} Select Check now to see the playlist as it is now.`,
      }
    }
  })
}
/**
 * Keep what a replacement means for the next check: the new recording is the
 * counterpart of whatever the old entry was matched to, and an old entry the
 * service could not remove waits for the person to remove it.
 * `existingAt` is where the chosen recording already was, when it was.
 */
async function rememberReplacement(
  pair: Pair,
  issue: Issue,
  position: number,
  old: Track | undefined,
  target: Track,
  manualRemoval: boolean,
  existingAt?: number,
): Promise<void> {
  const memory = await readMemory(pair.id)
  const waiting = standingIn(memory)
  // The memory holds both playlists as the plan read them, entry for entry.
  const live = memory.source
    .map((_, index) => index)
    .filter((index) => !waiting.some((item) => isReplaced(item, 'source', memory.source[index])))
  const shared = sharedIn(memory)
  const { own, also } = align(
    live.map((index) => memory.source[index]),
    memory.destination,
    memory.links,
    waitingAt(waiting, 'destination', memory.destination),
    shared,
  )
  if (issue.side === 'destination') {
    // Every track the old entry stood for now has the new recording: the one
    // whose own entry it was, and those that shared it.
    const counterparts = live
      .filter((_, index) => own[index] === position || also[index] === position)
      .map((index) => memory.source[index].id)
    // So has a track that is on its way to the leading playlist and belongs
    // with this entry, unless another entry holds the same recording.
    const gone = new Set([position, ...waitingAt(waiting, 'destination', memory.destination)])
    if (old && !memory.destination.some((track, at) => track.id === old.id && !gone.has(at)))
      for (const item of lagging(waiting, memory.source, memory.destination))
        if (item.side === 'source' && memory.links[item.by] === old.id) counterparts.push(item.by)
    for (const id of counterparts) memory.links[id] = target.id
    setPicked(memory, {
      ...memory.picked,
      ...Object.fromEntries(counterparts.map((id) => [id, recordingOf(target)])),
    })
    // An entry that stays may already be another track's counterpart: the
    // tracks then share it, and none is added again. All but the first of
    // several that came with the old entry share whatever took its place.
    const taken = existingAt !== undefined && own.includes(existingAt)
    for (const id of counterparts.slice(taken ? 0 : 1)) shared.add(id)
    setShared(memory, shared)
  } else {
    const place = live.indexOf(position)
    const at = own[place]
    // Only one copy of a sharing track shares (see `align`). The replaced
    // entry is that copy, or a further one that is not on the other playlist
    // yet: what takes the place of the latter is not there either.
    const sharing = also[place] !== undefined
    // Copies that share nothing are one as good as another, so which of
    // them has the entry is not for their order to say. While one copy has
    // an entry and another has none, the entry is that of a copy that stays:
    // what takes the place of the replaced one is a track of its own, with
    // nothing on the other playlist yet. (A recording a reading does not
    // list yet is there all the same, so nothing is concluded from it.)
    const late = lagging(waiting, memory.source, memory.destination).some(
      (item) => item.side === 'destination' && item.by === memory.links[old?.id || ''],
    )
    const uneven =
      !sharing &&
      !late &&
      live.some(
        (index, nth) =>
          index !== position &&
          memory.source[index].id === old?.id &&
          (own[nth] !== undefined || also[nth] !== undefined) !== (at !== undefined),
      )
    const further = !!old && ((at === undefined && !sharing && shared.has(old.id)) || uneven)
    const counterpart = further
      ? undefined
      : at === undefined
        ? memory.links[old?.id || '']
        : memory.destination[at].id
    // A recording that was already in the playlist keeps the counterpart it has.
    const mine = existingAt === undefined ? undefined : own[live.indexOf(existingAt)]
    if (counterpart && mine === undefined) {
      memory.links[target.id] = counterpart
      const choice = old && memory.picked?.[old.id]
      if (choice) setPicked(memory, { ...memory.picked, [target.id]: choice })
      // The copy that shared its entry hands the share on with the link. Any
      // other copy of it was not sharing, and does not start to.
      if (old && sharing) {
        shared.delete(old.id)
        shared.add(target.id)
        setShared(memory, shared)
        // The link went with the share. A further copy keeps it only where
        // one of them has an entry of its own under it.
        const owns = live.some(
          (index, at) =>
            index !== position && memory.source[index].id === old.id && own[at] !== undefined,
        )
        if (!owns) delete memory.links[old.id]
      }
    }
  }
  if (old) {
    // An entry that was itself a replacement hands its place on.
    const earlier = cleanReplaced(memory.replaced).map((item) =>
      item.side === issue.side && item.by === old.id ? { ...item, by: target.id } : item,
    )
    // Kept whatever the service can do: for a few minutes the new recording
    // counts as being there, even when a reading does not list it yet.
    memory.replaced = [
      ...earlier,
      {
        side: issue.side,
        ...(old.entryId ? { entryId: old.entryId } : {}),
        id: old.id,
        by: target.id,
        recording: recordingOf(target),
        at: new Date().toISOString(),
        ...(manualRemoval ? {} : { removed: true as const }),
      },
    ]
  }
  await saveMemory(pair.id, memory)
}

/**
 * Why an unattended run leaves the removals of `plan` to a person, in the
 * words Activity shows. Undefined when it may make them.
 */
function removalsRefused(pair: Pair, plan: Plan): string | undefined {
  if (!plan.removals.length) return undefined
  if (plan.blocked) return ', because Apple Music does not let apps remove playlist tracks.'
  if (pair.auto !== 'all')
    return '. This sync adds tracks automatically, and leaves removals to you.'
  // Nothing on the destination matched the source: the source read empty, or
  // is another playlist altogether. Removing everything is then never done
  // without a person.
  if (!plan.unchanged) return ', because no track of the playlist matched.'
  if (
    plan.removals.length > Math.max(5, AUTO_REMOVAL_SHARE * (plan.removals.length + plan.unchanged))
  )
    return ', because one check would remove more than a quarter of the playlist.'
  return undefined
}
/**
 * Say in Activity why an unattended run changed nothing: tracks to add wait
 * for a person, or removals do, or both. Written once for the same waiting
 * changes, not on every scheduled run. Returns whether a line was written.
 */
function noteNothingApplied(
  state: BridgeState,
  pair: Pair,
  plan: Plan,
  held: number,
  refused: string | undefined,
): boolean {
  const decide = plan.additions.filter((match) => !additionReady(match)).length
  // Ready, but chosen or cleared by the decision model alone.
  const approve = plan.additions.length - decide
  // Removals this run may not make at all, whatever happens to the additions.
  const kept = refused ? plan.removals.length : 0
  if (!decide && !approve && !kept) return false
  // A check makes a new plan each time, so the plan's id says nothing. The
  // two playlists as they were read, and what waits, do. Where only removals
  // wait, the removals themselves say it: the playlists change with every
  // automatic addition, and the same removals must not be reported after each.
  const key = (
    decide || approve
      ? [plan.sourceHash, plan.destinationHash, decide, approve, held, kept, refused]
      : ['removals', refused, ...plan.removals.map((track) => track.entryId || track.id).sort()]
  ).join(':')
  if (pair.nothingApplied === key) return false
  pair.nothingApplied = key
  const waiting = decide + approve
  const parts = [
    decide ? `${decide} to decide` : '',
    // Nothing can be applied by hand either while a track is undecided.
    approve ? `${approve} ${decide ? 'waiting' : 'ready'} for you to apply` : '',
    held
      ? `${formatCount(held, 'removal')} ${held === 1 ? 'waits' : 'wait'} until ${waiting === 1 ? 'it is' : 'they are'} ${decide ? 'decided' : 'applied'}`
      : '',
    kept ? `${formatCount(kept, 'removal')} ${kept === 1 ? 'waits' : 'wait'} for you` : '',
  ].filter(Boolean)
  // The reason brings its own punctuation: ", because …." or ". This sync …."
  log(state, pair, `Nothing applied: ${parts.join(', ')}${refused || '.'}`, 'success')
  return true
}
/**
 * After a write: a playlist that must hold tracks now and reads as empty, or
 * could not be read, is known to have had some. The next check then does not
 * take it for a new one and fill it again. `had`: what it held before.
 */
function noteEmpty(memory: Memory, had: Track[], added: Match[], removed: number): void {
  // Everything was removed: the tracks of the last reading are gone too.
  const cleared = removed > 0 && had.length + added.length <= removed
  if (cleared) memory.destination = []
  const held =
    memory.destination.length || cleared
      ? []
      : had.length
        ? had
        : added.map((match) => match.target as Track)
  setBefore(memory, { ...memory.before, destination: held })
}
export interface ApplyOptions {
  /** Unattended run: apply only what needs no decision, keep the rest. */
  auto?: boolean
}
/** What an apply did. */
export interface Applied {
  added: number
  removed: number
  /** Changes that still wait. */
  left: number
  /** Which tracks were not added because the service no longer has their recording, in a sentence. */
  missed?: string
}
/**
 * The service on `side` no longer has a recording. It is not offered again for
 * any track, by this list or the next check: a track that would use it waits
 * for another one, and the saved searches lose it.
 */
function forget(
  plan: Plan,
  memory: Memory,
  side: Issue['side'],
  { id, title }: Track,
  service: string,
  rules: Rules,
): void {
  for (const item of plan.issues || []) {
    if (item.side !== side) continue
    const rest = without(item.candidates, id)
    if (item.suggestedId === id) rankReplacements(item, [], rules, rest)
    else item.candidates = rest
  }
  // Tracks are added to the playlist that is copied to, so only that service counts.
  for (const match of side === 'destination' ? plan.additions : []) {
    const listed = match.candidates.length
    match.candidates = without(match.candidates, id)
    if (match.target?.id === id) {
      match.reason = `${service} no longer has the recording “${title}”`
      delete match.target
      delete match.verdict
      delete match.pickedByModel
      delete match.searched
      if (memory.links[match.source.id] === id) delete memory.links[match.source.id]
    } else if (!match.target && match.candidates.length < listed && !recordingGone(match))
      match.reason = waitingReason(match, rules)
  }
  setPicked(memory, memory.picked || {})
  for (const [key, saved] of Object.entries(memory.searches || {})) {
    const other = key.startsWith('issue:')
      ? !key.startsWith(`issue:${side}:`)
      : side !== 'destination'
    if (other || !saved.candidates.some((track) => track.id === id)) continue
    saved.candidates = without(saved.candidates, id)
    // Nobody has searched since the recording went.
    delete saved.asked
  }
}
function missedText(missed: Match[], service: string): string | undefined {
  if (!missed.length) return undefined
  const names = [...new Set(missed.map((match) => `“${match.source.title}”`))]
  const last = names.length > 3 ? `${names.length - 3} more` : names[names.length - 1]
  const first = names.slice(0, Math.min(3, names.length - 1)).join(', ')
  return names.length === 1
    ? `${last} was not added, because ${service} no longer has the recording chosen for it.`
    : `${first} and ${last} were not added, because ${service} no longer has the recordings chosen for them.`
}
export async function applyPlan(
  planId: string,
  factory: ProviderFactory = providerFor,
  options: ApplyOptions = {},
): Promise<Applied> {
  return locked(async () => {
    const state = await readState()
    const plan = state.plans.find((p) => p.id === planId)
    const pair = state.pairs.find((p) => p.id === plan?.pairId)
    if (!plan || !pair || plan.state !== 'pending')
      throw new Refusal('These changes are out of date. Select Check now, then try again.')
    if (Date.now() - Date.parse(plan.createdAt) > PLAN_MAX_AGE_MS)
      throw new Refusal('These changes are out of date. Select Check now, then try again.')
    if (!options.auto) {
      // Removals this service cannot make are the person's to do; the
      // additions are still applied.
      if (plan.blocked && !plan.additions.length) throw new Refusal(plan.blocked)
      if (plan.additions.some((match) => !match.target))
        throw new Refusal('Choose a recording for every unmatched track before applying.')
      if (plan.additions.some((match) => !additionReady(match)))
        throw new Refusal(
          'Some recordings are flagged by your library rules. Choose another recording, select Keep this recording, or select Never add, before applying.',
        )
    }
    const certain = options.auto ? plan.additions.filter(additionCertain) : plan.additions
    const additions = options.auto && plan.emptied ? [] : certain
    const refused = !options.auto
      ? undefined
      : additions.length < certain.length
        ? ', because the playlist had tracks at an earlier check and is empty now.'
        : removalsRefused(pair, plan)
    const allowed = plan.blocked || refused ? [] : plan.removals
    // An addition that waits for a person often has its counterpart already
    // on the destination under another name, where it is listed as a removal:
    // "Perfect (Official Lyric Video)" for "Perfect". An unattended run
    // therefore removes nothing until every addition of the check is made.
    let held = options.auto && additions.length < plan.additions.length ? allowed.length : 0
    let removals = held ? [] : allowed
    if (!additions.length && !removals.length) {
      if (options.auto && noteNothingApplied(state, pair, plan, held, refused))
        await saveState(state)
      return { added: 0, removed: 0, left: plan.additions.length + plan.removals.length }
    }
    const source = await factory(pair.source)
    const destination = await factory(otherProvider(pair.source))
    const [sourceTracks, destinationTracks] = await Promise.all([
      source.tracks(pair.sourceId),
      destination.tracks(pair.destinationId),
    ])
    if (
      fingerprint(sourceTracks) !== plan.sourceHash ||
      fingerprint(destinationTracks) !== plan.destinationHash
    ) {
      plan.state = 'failed'
      plan.error =
        'A playlist has changed since the last check. Select Check now, then apply again.'
      await saveState(state)
      // Not a refusal: nothing was written to a playlist, but the changes
      // were marked as failed, so "nothing was done" would not be true.
      throw new Error(plan.error)
    }
    plan.state = 'applying'
    await saveState(state)
    const memory = await readMemory(pair.id)
    // A process that is stopped midway saves nothing more. What was being
    // written to a playlist without tracks is noted first (see `noteEmpty`).
    if (additions.length && !lastHeld(memory, 'destination').length) {
      const noted = { ...memory }
      noteEmpty(noted, [], additions, 0)
      await saveMemory(pair.id, noted)
    }
    const service = providerName(otherProvider(pair.source))
    /** Additions that were made, and those whose recording the service no longer has. */
    const made: Match[] = []
    const missed: Match[] = []
    // Set by the first recording that is not found, until an add succeeds.
    let playlistSeen = false
    let added = 0
    let removed = 0
    const forgetMissed = async () => {
      const rules = await readRules()
      for (const { target } of missed)
        if (target) forget(plan, memory, 'destination', target, service, rules)
    }
    try {
      // Add first. An unavailable recording can never cause a destructive removal.
      for (const match of additions) {
        try {
          // A further copy of a recording that was not found is not tried.
          if (missed.some((item) => item.target?.id === match.target?.id)) {
            missed.push(match)
            continue
          }
          await destination.add(pair.destinationId, match.target as Track)
        } catch (error) {
          // A deleted playlist ends the apply. For a recording the service no
          // longer has, the other tracks do not wait.
          if (!notFound(error)) throw error
          playlistSeen ||= await stillThere(destination, pair.destinationId)
          if (!playlistSeen) throw error
          missed.push(match)
          continue
        }
        playlistSeen = false
        made.push(match)
        memory.links[match.source.id] = (match.target as Track).id
        // The track has an entry of its own now. A second copy of a sharing
        // track was added for itself: the first one still shares.
        const shared = sharedIn(memory)
        const copies = memory.source.filter((track) => track.id === match.source.id).length
        if (copies < 2 && shared.delete(match.source.id)) setShared(memory, shared)
        added++
      }
      // As for an addition that waits: its counterpart may be among the removals.
      if (missed.length) {
        held ||= removals.length
        removals = []
        await forgetMissed()
      }
      for (const track of removals) {
        await destination.remove(pair.destinationId, track)
        removed++
      }
      plan.additions = plan.additions.filter((match) => !made.includes(match))
      plan.removals = plan.removals.filter((track) => !removals.includes(track))
      pair.syncedAt = new Date().toISOString()
      delete pair.error
      const left = plan.additions.length + plan.removals.length
      // The destination is read once more so the comparison, and any part of
      // the preview still to decide, match what is now there.
      const after = await destination.tracks(pair.destinationId).catch(() => null)
      const had = lastHeld(memory, 'destination')
      if (after) {
        // A withdrawn entry keeps the identity it had, as it does in a check.
        const before = lastHeld(memory, 'destination')
        memory.destination = after.map((track) =>
          track.unavailable ? withdrawn(track, remembered(track, before)) : track,
        )
        memory.checkedAt = pair.syncedAt
        plan.destinationHash = fingerprint(after)
        // Adding and removing moves entries. A problem keeps pointing at its
        // own entry, and one whose entry is gone is no longer a problem.
        plan.issues = plan.issues?.filter((issue) => {
          if (issue.side !== 'destination') return true
          const at = entryAt(issue, after)
          if (at >= 0) issue.position = at
          return at >= 0
        })
        // A removal that is still listed says where its track is now.
        const placed = new Set<number>()
        for (const removal of plan.removals) {
          const at = after.findIndex(
            (track, index) =>
              !placed.has(index) &&
              (removal.entryId ? track.entryId === removal.entryId : track.id === removal.id),
          )
          if (at >= 0) {
            placed.add(at)
            removal.position = at
          } else delete removal.position
        }
      }
      noteEmpty(memory, had, made, removed)
      // Problem tracks nobody has decided on keep the check open too: calling
      // it applied would take them off every list until the next check.
      const problems = plan.issues?.length || 0
      if ((left || problems) && after) {
        plan.state = 'pending'
        plan.id = randomUUID()
        plan.unchanged += added
      } else if (left || problems) {
        // Without the new reading the rest cannot be applied safely, and
        // calling the changes applied would hide what is left: changes, or
        // problem tracks nobody has decided on.
        plan.state = 'failed'
        const rest = [
          left ? formatCount(left, 'change') : '',
          problems ? formatCount(problems, 'problem track') : '',
        ].filter(Boolean)
        plan.error = `${changedText(added, removed)}, but the playlist could not be read again afterwards. ${rest.join(' and ')} still ${left + problems === 1 ? 'waits' : 'wait'}. Select Check now.`
      } else plan.state = 'applied'
      const missedNote = missedText(missed, service)
      // What is left is counted the way the page counts it.
      const decide =
        plan.additions.filter((match) => !additionReady(match)).length + (plan.issues?.length || 0)
      // A held removal is already named in its own sentence, so it is not
      // counted as ready as well.
      const ready =
        plan.additions.filter(additionReady).length +
        (plan.blocked || held ? 0 : plan.removals.length)
      const byHand = plan.blocked ? plan.removals.length : 0
      const waiting = [
        decide ? `${decide} to decide` : '',
        // Apply stays unavailable while a track to add is undecided.
        ready
          ? `${ready} ${plan.additions.every(additionReady) ? 'ready' : 'waiting'} to apply`
          : '',
        byHand ? `${byHand} to remove yourself` : '',
      ].filter(Boolean)
      log(
        state,
        pair,
        [
          added + removed || !missedNote
            ? `${changedText(added, removed, Boolean(options.auto))}.`
            : '',
          missedNote,
          held
            ? `${formatCount(held, 'removal')} ${held === 1 ? 'waits' : 'wait'} until every track to add is decided, because a track to remove may be the recording one of them needs.`
            : '',
          // After a failed reading the counts are no longer known to be true.
          waiting.length && plan.state === 'pending' ? `${waiting.join(', ')}.` : '',
          plan.state === 'failed'
            ? 'The playlist could not be read again afterwards. Select Check now.'
            : '',
        ]
          .filter(Boolean)
          .join(' '),
        plan.state === 'failed' || missedNote ? 'error' : 'success',
      )
      return { added, removed, left, ...(missedNote && { missed: missedNote }) }
    } catch (error) {
      noteEmpty(memory, lastHeld(memory, 'destination'), made, removed)
      plan.state = 'failed'
      await forgetMissed()
      const reason = explain(error, 'The service stopped answering.')
      const skipped = missedText(missed, service)
      // Most reasons already end by saying to check again.
      const next = reason.includes('Check now')
        ? ''
        : ' Select Check now to see the remaining changes.'
      const done =
        added + removed
          ? `${changedText(added, removed)}, then stopped.${skipped ? ` ${skipped}` : ''}`
          : skipped
            ? `${skipped} Stopped at the next change.`
            : 'Stopped at the first change.'
      plan.error = `${done} ${reason}${next}`
      pair.error = plan.error
      log(state, pair, plan.error, 'error')
      throw new Error(plan.error)
    } finally {
      await saveMemory(pair.id, memory)
      await saveState(state)
      if (added || removed) await nudgeDownloader(pair)
    }
  })
}

/** What the changes of a check say once the apply that was writing them stopped midway. */
export const APPLY_INTERRUPTED =
  'Applying these changes was interrupted before it finished, so some of them may have been made. Select Check now to see what is left.'
/**
 * The saved state, for showing to a person or an agent.
 *
 * An apply holds the lock from start to end, and marks its changes
 * `applying` meanwhile. Changes still marked so while nobody holds the lock
 * were left by a process that stopped mid-apply: nothing will finish them,
 * and they would read as "in sync". They are marked as a failed apply here.
 * Taking the lock is the test: it is refused while an apply runs, and given
 * when the lock is free or was left behind by a process that is gone.
 */
export async function readStateSettled(): Promise<BridgeState> {
  const state = await readState()
  if (!state.plans.some((plan) => plan.state === 'applying')) return state
  try {
    return await locked(async () => {
      const current = await readState()
      for (const plan of current.plans) {
        if (plan.state !== 'applying') continue
        plan.state = 'failed'
        plan.error = APPLY_INTERRUPTED
        const pair = current.pairs.find((item) => item.id === plan.pairId)
        if (pair) log(current, pair, APPLY_INTERRUPTED, 'error')
      }
      await saveState(current)
      return current
    })
  } catch {
    // The lock is held: the apply is running, or another change is.
    return state
  }
}

/**
 * One scheduled pass over a pair: check it, then apply whatever its
 * automatic setting allows. Used by the watcher.
 */
export async function runScheduled(
  id: string,
  factory: ProviderFactory = providerFor,
): Promise<void> {
  const plan = await previewPair(id, factory)
  const state = await readState()
  const pair = state.pairs.find((p) => p.id === id)
  if (pair?.auto && hasChanges(plan)) await applyPlan(plan.id, factory, { auto: true })
}
