import { firstArtwork } from './artwork.ts'
import { randomUUID } from 'node:crypto'
import { requestSync } from '../control.ts'
import { readAi, verifyTracks, type AiConfig } from './ai.ts'
import { blockedIssues, ruleVerdict } from './era.ts'
import { formatCount } from '../format.ts'
import { explain } from './errors.ts'
import { chooseMatch, fingerprint, sameTrack, scoreReplacement } from './matching.ts'
import { plainTitle, providerFor, QuotaError, type MusicProvider } from './providers.ts'
import { DEFAULT_RULES, rulesEmpty, rulesKey, type Rules } from './rules.ts'
import {
  cleanReplaced,
  locked,
  readMemory,
  readRules,
  readState,
  saveMemory,
  saveState,
  type Memory,
  type Replaced,
} from './storage.ts'
import {
  additionCertain,
  additionReady,
  otherProvider,
  PLAN_MAX_AGE_MS,
  type BridgeState,
  type CompareRow,
  type Comparison,
  type Issue,
  type Pair,
  type Plan,
  type Provider,
  type Removal,
  type Track,
  type Verdict,
} from './types.ts'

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

/**
 * Line the two playlists up, using known links before metadata. Entries of
 * `destination` at the places in `skip` are nobody's counterpart.
 */
function align(
  source: Track[],
  destination: Track[],
  links: Record<string, string>,
  skip: Iterable<number> = [],
): Array<number | undefined> {
  const taken = new Set<number>(skip)
  return source.map((track) => {
    const linked = links[track.id]
    let index = destination.findIndex(
      (candidate, at) => !taken.has(at) && (candidate.id === linked || sameTrack(track, candidate)),
    )
    if (index < 0) return undefined
    // Prefer the linked recording over a metadata lookalike further up.
    if (linked && destination[index].id !== linked) {
      const exact = destination.findIndex(
        (candidate, at) => !taken.has(at) && candidate.id === linked,
      )
      if (exact >= 0) index = exact
    }
    taken.add(index)
    return index
  })
}

/** Whether `track` is the old entry of a replacement the service could not finish. */
const isReplaced = (item: Replaced, side: Replaced['side'], track: Track) =>
  item.side === side && (item.entryId ? track.entryId === item.entryId : track.id === item.id)
/** Whether the recording that took the old entry's place is in `tracks`. */
const replacementListed = (item: Replaced, tracks: Track[]) =>
  tracks.some((track) => track.id === item.by && !isReplaced(item, item.side, track))
/**
 * The replacements still waiting for a person: the old entry and the
 * recording that took its place are both still in the playlist. Once the
 * person has removed either, the entry is judged like any other again.
 *
 * A service can answer with the playlist as it was a moment before an add.
 * So for a few minutes after a replacement, a reading without the new
 * recording does not end the wait. A reading without the old entry does, at
 * once: the person removed it.
 */
function standing(
  memory: Memory,
  source: Track[],
  destination: Track[],
  now = Date.now(),
): Replaced[] {
  return cleanReplaced(memory.replaced).filter((item) => {
    const tracks = item.side === 'source' ? source : destination
    if (!tracks.some((track) => isReplaced(item, item.side, track))) return false
    if (replacementListed(item, tracks)) return true
    const age = item.at ? now - Date.parse(item.at) : Infinity
    return age >= 0 && age < REPLACEMENT_GRACE
  })
}

/** The source recordings of `memory` that share another track's entry (see `Memory.shared`). */
const sharedIn = (memory: Memory) =>
  new Set(
    (Array.isArray(memory.shared) ? memory.shared : []).filter((id) => typeof id === 'string'),
  )

export function compare(memory: Memory): Comparison {
  // A source entry that was replaced, and waits to be removed by hand, is no
  // longer part of what the playlist should hold.
  const replaced = standing(memory, memory.source, memory.destination)
  const source = memory.source.filter(
    (track) =>
      (!track.unavailable || track.title !== 'Unavailable track') &&
      !replaced.some((item) => isReplaced(item, 'source', track)),
  )
  const { destination } = memory
  // Nor is a destination entry that waits to be removed anyone's counterpart.
  const old = destination
    .map((_, at) => at)
    .filter((at) => replaced.some((item) => isReplaced(item, 'destination', destination[at])))
  const matched = align(source, destination, memory.links, old)
  // A track that shares another track's entry is on both playlists too.
  const shared = sharedIn(memory)
  const sharedAt = (track: Track, index: number) =>
    matched[index] === undefined && shared.has(track.id)
      ? destination.findIndex(
          (candidate, at) =>
            candidate.id === memory.links[track.id] &&
            !replaced.some((item) => isReplaced(item, 'destination', destination[at])),
        )
      : -1
  const pairs = matched
    .map((at, index) => ({ at, index }))
    .filter((item): item is { at: number; index: number } => item.at !== undefined)
  const moved = outOfSequence(pairs.map((item) => item.at))
  const movedSources = new Set(
    pairs.filter((_, index) => moved.has(index)).map((item) => item.index),
  )
  const rows: CompareRow[] = source.map((track, index) => {
    const at = matched[index]
    const also = sharedAt(track, index)
    if (also >= 0)
      return {
        state: 'same',
        source: track,
        destination: destination[also],
        sourcePosition: index + 1,
        destinationPosition: also + 1,
      }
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
  const used = new Set(matched.filter((at) => at !== undefined))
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
const searchFresh = (entry: { at: string } | undefined) =>
  Boolean(entry) && Date.now() - Date.parse(entry!.at) < SEARCH_TTL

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
  const lagging = replaced.filter(
    (item) => !replacementListed(item, item.side === 'source' ? sourceRaw : destinationRaw),
  )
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
  const sourceTracks = restore(sourceRaw, old.source, 'source')
  const destinationTracks = restore(destinationRaw, old.destination, 'destination')

  const skipped = new Set(pair.skipped || [])
  const links = { ...old.links }
  const searches: NonNullable<Memory['searches']> = {}
  const searched = options.searched || {}
  const byHand = destinationTracks.filter((track) => awaitsRemoval('destination', track))
  const remaining = destinationTracks.filter((track) => !byHand.includes(track))
  const additions: Plan['additions'] = []
  let unchanged = 0
  // Once the service's daily allowance is spent, the remaining tracks are
  // listed without candidates and searched for by a later check.
  let searchLimited = 0
  const take = (index: number) => {
    remaining.splice(index, 1)
    unchanged++
  }
  // A track that shares another track's entry is placed after the others,
  // so it never takes the entry the other one needs. It is satisfied by a
  // spare copy when there is one, and otherwise by the entry it shares.
  const shared = sharedIn(old)
  const sharesEntry = (track: Track) =>
    shared.has(track.id) &&
    destinationTracks.some(
      (candidate) => candidate.id === links[track.id] && !awaitsRemoval('destination', candidate),
    )
  const ordered = [
    ...sourceTracks.filter((track) => !shared.has(track.id)),
    ...sourceTracks.filter((track) => shared.has(track.id)),
  ]
  for (const track of ordered) {
    if (skipped.has(track.id) || awaitsRemoval('source', track)) continue
    // An unidentified dead entry cannot be searched for; it is reported only.
    if (track.unavailable && track.title === 'Unavailable track') continue
    let index = remaining.findIndex((candidate) => sameTrack(track, candidate))
    if (index < 0 && links[track.id])
      index = remaining.findIndex((candidate) => candidate.id === links[track.id])
    if (index >= 0) {
      take(index)
      continue
    }
    if (
      sharesEntry(track) ||
      lagging.some((item) => item.side === 'destination' && item.by === links[track.id])
    ) {
      unchanged++
      continue
    }
    // Search results are kept for a week. A track still waiting for a
    // decision would otherwise cost a search on every scheduled check.
    // The same recording listed twice is searched for once: the second row
    // reuses what this check found for the first.
    const saved = old.searches?.[track.id]
    const cached = searchFresh(saved) ? saved : searched[track.id]
    let candidates: Track[] = []
    let limited = false
    if (cached) candidates = cached.candidates
    else if (searchLimited) limited = true
    else
      try {
        candidates = await destination.search(track)
        searched[track.id] = { at: new Date().toISOString(), candidates }
      } catch (error) {
        if (!(error instanceof QuotaError)) throw error
        limited = true
      }
    if (limited) {
      searchLimited++
      additions.push({
        source: track,
        candidates: [],
        reason: 'Not searched yet: today’s search allowance is used up',
      })
      continue
    }
    const match = chooseMatch(track, candidates, rules, MAX_CANDIDATES)
    // A recording the user chose on an earlier check stays chosen.
    const chosen = match.candidates.find((candidate) => candidate.id === links[track.id])
    if (chosen) {
      match.target = chosen
      delete match.reason
    }
    index = match.target
      ? remaining.findIndex((candidate) => candidate.id === match.target?.id)
      : -1
    if (index >= 0) {
      links[track.id] = match.target!.id
      take(index)
    } else {
      additions.push(match)
      searches[track.id] = cached || searched[track.id]
    }
  }
  for (const item of lagging) {
    if (item.side !== 'source' || !links[item.by]) continue
    const index = remaining.findIndex((candidate) => candidate.id === links[item.by])
    if (index >= 0) take(index)
  }

  // --- Library rules -----------------------------------------------------
  // Verdicts given under other rules say nothing about these.
  const key = rulesKey(rules)
  const verdicts = old.rulesKey === key ? { ...old.verdicts } : {}
  let verifierError: string | undefined
  if (pair.eraCheck !== false && !rulesEmpty(rules)) {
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
    // Where searching costs nothing, flagged entries arrive with a
    // replacement already looked up, so a person only has to approve it.
    const lookups = issues
      .filter((issue) => issue.kind === 'not-original' && issue.now)
      .filter((issue) => (issue.side === 'source' ? source : destination).freeSearch)
      .slice(0, SUGGEST_BUDGET)
    for (const issue of lookups) {
      const cacheKey = `issue:${issue.side}:${issue.now!.id}`
      const saved = old.searches?.[cacheKey]
      const cached = searchFresh(saved) ? saved : searched[cacheKey]
      try {
        const entry = cached || {
          at: new Date().toISOString(),
          candidates: await (issue.side === 'source' ? source : destination).search(issue.now!, {
            album: issue.verdict?.originalAlbum,
          }),
        }
        searches[cacheKey] = searched[cacheKey] = entry
        rankReplacements(issue, entry.candidates, rules)
      } catch {
        // A suggestion is a convenience. The entry is still listed, and Find
        // replacements searches again on request.
      }
    }
    if (options.ai?.enabled && !verifierError)
      await modelSuggest(
        lookups.filter((issue) => issue.candidates.length),
        options.ai,
        rules,
        options.verify,
      )
  }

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
  const order = align(
    live,
    destinationTracks,
    links,
    byHand.map((track) => destinationTracks.indexOf(track)),
  ).filter((at): at is number => at !== undefined)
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
    verifierError,
    searchLimited: searchLimited || undefined,
    state: 'pending',
    blocked:
      removals.length && !destination.canRemove
        ? `Apple Music does not let apps remove playlist tracks. Remove the listed tracks in Apple Music, then select Check now${pair.mode === 'mirror' && removals.length > byHand.length ? ', or change this sync to additions only' : ''}.`
        : undefined,
  }
  return {
    plan,
    verifierError,
    memory: {
      checkedAt: plan.createdAt,
      source: sourceTracks,
      destination: destinationTracks,
      links,
      verdicts,
      rulesKey: key,
      searches,
      replaced: replaced.length ? replaced : undefined,
      shared: sourceTracks.some(sharesEntry)
        ? [...new Set(sourceTracks.filter(sharesEntry).map((track) => track.id))]
        : undefined,
    },
  }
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
  if (!wanted) return
  const current = issue.now?.id
  const pool = [...new Map([...keep, ...found].map((track) => [track.id, track])).values()].filter(
    (track) => track.id !== current,
  )
  // The entry may be flagged for being "(Live)" or a remix. Its replacement
  // then carries the plain title, and is by definition another recording.
  const plain = plainTitle(wanted.title)
  const score = (source: Track, candidate: Track) => scoreReplacement(source, plain, candidate)
  const match = chooseMatch(wanted, pool, rules, MAX_CANDIDATES, score)
  // What a person searched for stays listed, even where it ranks low.
  const kept = keep.filter((track) => track.id !== current)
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
    // A pair made before covers were kept, or whose playlist has none of its own.
    pair.trackCount = result.memory.source.length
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
  })
}

/** Load a pending plan and its pair, or explain why it cannot be edited. */
function pending(state: BridgeState, planId: string): { plan: Plan; pair: Pair } {
  const plan = state.plans.find((p) => p.id === planId)
  const pair = state.pairs.find((p) => p.id === plan?.pairId)
  if (!plan || !pair || plan.state !== 'pending')
    throw new Error('These changes are out of date. Select Check now, then try again.')
  return { plan, pair }
}
const addition = (plan: Plan, sourceId: string, index?: number) => {
  const at =
    index !== undefined && plan.additions[index]?.source.id === sourceId
      ? index
      : plan.additions.findIndex((m) => m.source.id === sourceId)
  if (at < 0)
    throw new Error(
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
    if (!target) throw new Error('Choose a recording from the search results.')
    match.target = target
    delete match.reason
    // A person's choice replaces any earlier verdict; the rules still apply
    // to the new recording, and choosing it does not accept a flagged one.
    match.verdict = pair.eraCheck === false ? undefined : ruleVerdict(target, await readRules())
    delete match.pickedByModel
    const existing = plan.unmatchedDestination.findIndex((track) => track.id === targetId)
    if (existing >= 0) {
      const [track] = plan.unmatchedDestination.splice(existing, 1)
      const removal = plan.removals.findIndex(
        (item) => item.id === track.id && item.entryId === track.entryId,
      )
      if (removal >= 0) plan.removals.splice(removal, 1)
      plan.additions = plan.additions.filter((item) => item !== match)
      plan.unchanged++
    }
    const memory = await readMemory(pair.id)
    memory.links[sourceId] = targetId
    await saveMemory(pair.id, memory)
    if (!plan.removals.length) delete plan.blocked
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
    if (!match.target || !match.verdict) throw new Error('Choose a recording before accepting it.')
    match.verdict.accepted = true
    pair.accepted = [...new Set([...(pair.accepted || []), match.target.id])]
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
    plan.additions.splice(addition(plan, sourceId, index), 1)
    pair.skipped = [...new Set([...(pair.skipped || []), sourceId])]
    plan.id = randomUUID()
    await saveState(state)
    return plan
  })
}

const issueOf = (plan: Plan, issueId: string): Issue => {
  const issue = plan.issues?.find((item) => item.id === issueId)
  if (!issue)
    throw new Error('That problem is no longer listed. Select Check now to see the current list.')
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
      throw new Error(
        'This track was already unavailable at the first check, so its title is unknown. Select Search to find it by name, or replace it in the service’s own app.',
      )
    const provider = await factory(sideOf(pair, issue.side).provider)
    const rules = await readRules()
    const found = words
      ? await provider.searchText(words)
      : await provider.search(wanted!, { album: issue.verdict?.originalAlbum, deep: true })
    if (wanted)
      rankReplacements(
        issue,
        words ? [] : found,
        rules,
        words ? [...found, ...issue.candidates] : [],
      )
    else {
      issue.candidates = found.slice(0, MAX_CANDIDATES)
      issue.searched = true
    }
    const ai = await readAi()
    if (ai.enabled && wanted && issue.candidates.length) await modelSuggest([issue], ai, rules)
    // The candidates changed, so an id read before the search is out of date,
    // as after searchMatch.
    plan.id = randomUUID()
    await saveState(state)
    return plan
  })
}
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
    } else if (!match.target)
      match.reason = match.candidates.length ? 'Choose the correct recording' : 'No recording found'
    const memory = await readMemory(pair.id)
    memory.searches = {
      ...memory.searches,
      [match.source.id]: { at: new Date().toISOString(), candidates: match.candidates },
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
    if (!target) throw new Error('Choose a replacement from the search results.')
    const { provider: service, playlistId } = sideOf(pair, issue.side)
    const provider = await factory(service)
    const current = await provider.tracks(playlistId)
    const expected = issue.side === 'source' ? plan.sourceHash : plan.destinationHash
    if (fingerprint(current) !== expected)
      throw new Error(
        'The playlist has changed since the last check. Select Check now, then try again.',
      )
    // The entry is found again by what it is, not only by where it was: an
    // apply since the check may have moved it.
    const position = entryAt(issue, current)
    if (position < 0)
      throw new Error(
        'The playlist has changed since the last check. Select Check now, then try again.',
      )
    const old = current[position]
    // Other entries that already hold the chosen recording. One that itself
    // waits to be removed by hand is not a recording to keep.
    const waiting = cleanReplaced((await readMemory(pair.id)).replaced)
    const copies = current
      .map((track, at) => ({ track, at }))
      .filter((item) => item.at !== position && item.track.id === target.id)
    const existing = copies.find(
      (item) => !waiting.some((record) => isReplaced(record, issue.side, item.track)),
    )
    if (copies.length && !existing)
      throw new Error(
        'That recording is an entry you already replaced, and it is still in the playlist. Choose another recording. Nothing was done.',
      )
    // Adding the recording the entry already holds would only make a second copy.
    if (!existing && old?.id === target.id)
      throw new Error(
        'That recording is the entry you are replacing. Choose another recording. Nothing was done.',
      )
    const name = (issue.was || issue.now)?.title
    try {
      // Add before removing: a failed add must not cost the playlist a track.
      if (!existing) await provider.add(playlistId, target, position)
      if (provider.canRemove && old) await provider.remove(playlistId, old)
    } catch (error) {
      const message = `Could not replace “${name || 'the track'}”. ${explain(error, 'The service did not answer.')}`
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
      return { plan: await check(state, pair, factory), manualRemoval, keptExisting }
    } catch (error) {
      // The playlist was changed. Failing here would tell the person, or an
      // agent, that it was not, and invite a second replacement.
      const done = existing
        ? `The recording already in the playlist was kept${manualRemoval ? '' : ' and the old track was removed'}`
        : 'The track was replaced'
      return {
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
  const waiting = standing(memory, memory.source, memory.destination)
  // The memory holds both playlists as the plan read them, entry for entry.
  const live = memory.source
    .map((_, index) => index)
    .filter((index) => !waiting.some((item) => isReplaced(item, 'source', memory.source[index])))
  const matched = align(
    live.map((index) => memory.source[index]),
    memory.destination,
    memory.links,
    memory.destination
      .map((_, at) => at)
      .filter((at) =>
        waiting.some((item) => isReplaced(item, 'destination', memory.destination[at])),
      ),
  )
  if (issue.side === 'destination') {
    const from = matched.indexOf(position)
    if (from >= 0) {
      const counterpart = memory.source[live[from]].id
      memory.links[counterpart] = target.id
      // The entry that stays is already another source track's counterpart:
      // the two now share it, and neither is added again.
      if (existingAt !== undefined && matched.includes(existingAt))
        memory.shared = [...new Set([...sharedIn(memory), counterpart])]
    }
  } else {
    const at = matched[live.indexOf(position)]
    const counterpart = at === undefined ? memory.links[old?.id || ''] : memory.destination[at].id
    // A recording that was already in the playlist keeps the counterpart it has.
    const own = existingAt === undefined ? undefined : matched[live.indexOf(existingAt)]
    if (counterpart && own === undefined) memory.links[target.id] = counterpart
  }
  if (old) {
    // An entry that was itself a replacement hands its place on.
    const earlier = cleanReplaced(memory.replaced).map((item) =>
      item.side === issue.side && item.by === old.id ? { ...item, by: target.id } : item,
    )
    const record: Replaced = {
      side: issue.side,
      ...(old.entryId ? { entryId: old.entryId } : {}),
      id: old.id,
      by: target.id,
      at: new Date().toISOString(),
    }
    const all = manualRemoval ? [...earlier, record] : earlier
    if (all.length) memory.replaced = all
    else delete memory.replaced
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
    approve ? `${approve} ready for you to apply` : '',
    held
      ? `${formatCount(held, 'removal')} ${held === 1 ? 'waits' : 'wait'} until ${waiting === 1 ? 'it is' : 'they are'} ${decide ? 'decided' : 'applied'}`
      : '',
    kept ? `${formatCount(kept, 'removal')} ${kept === 1 ? 'waits' : 'wait'} for you` : '',
  ].filter(Boolean)
  // The reason brings its own punctuation: ", because …." or ". This sync …."
  log(state, pair, `Nothing applied: ${parts.join(', ')}${refused || '.'}`, 'success')
  return true
}
export interface ApplyOptions {
  /** Unattended run: apply only what needs no decision, keep the rest. */
  auto?: boolean
}
export async function applyPlan(
  planId: string,
  factory: ProviderFactory = providerFor,
  options: ApplyOptions = {},
): Promise<{ added: number; removed: number; left: number }> {
  return locked(async () => {
    const state = await readState()
    const plan = state.plans.find((p) => p.id === planId)
    const pair = state.pairs.find((p) => p.id === plan?.pairId)
    if (!plan || !pair || plan.state !== 'pending')
      throw new Error('These changes are out of date. Select Check now, then try again.')
    if (Date.now() - Date.parse(plan.createdAt) > PLAN_MAX_AGE_MS)
      throw new Error('These changes are out of date. Select Check now, then try again.')
    if (!options.auto) {
      // Removals this service cannot make are the person's to do; the
      // additions are still applied.
      if (plan.blocked && !plan.additions.length) throw new Error(plan.blocked)
      if (plan.additions.some((match) => !match.target))
        throw new Error('Choose a recording for every unmatched track before applying.')
      if (plan.additions.some((match) => !additionReady(match)))
        throw new Error(
          'Some recordings are flagged by your library rules. Choose another recording, select Keep this recording, or select Never add, before applying.',
        )
    }
    const additions = options.auto ? plan.additions.filter(additionCertain) : plan.additions
    const refused = options.auto ? removalsRefused(pair, plan) : undefined
    const allowed = plan.blocked || refused ? [] : plan.removals
    // An addition that waits for a person often has its counterpart already
    // on the destination under another name, where it is listed as a removal:
    // "Perfect (Official Lyric Video)" for "Perfect". An unattended run
    // therefore removes nothing until every addition of the check is made.
    const held = options.auto && additions.length < plan.additions.length ? allowed.length : 0
    const removals = held ? [] : allowed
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
      throw new Error(plan.error)
    }
    plan.state = 'applying'
    await saveState(state)
    const memory = await readMemory(pair.id)
    let added = 0
    let removed = 0
    try {
      // Add first. An unavailable recording can never cause a destructive removal.
      for (const match of additions) {
        await destination.add(pair.destinationId, match.target as Track)
        memory.links[match.source.id] = (match.target as Track).id
        added++
      }
      for (const track of removals) {
        await destination.remove(pair.destinationId, track)
        removed++
      }
      plan.additions = plan.additions.filter((match) => !additions.includes(match))
      plan.removals = plan.removals.filter((track) => !removals.includes(track))
      pair.syncedAt = new Date().toISOString()
      delete pair.error
      const left = plan.additions.length + plan.removals.length
      // The destination is read once more so the comparison, and any part of
      // the preview still to decide, match what is now there.
      const after = await destination.tracks(pair.destinationId).catch(() => null)
      if (after) {
        // A withdrawn entry keeps the identity it had, as it does in a check.
        const before = memory.destination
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
        plan.error = `Added ${formatCount(added, 'track')} and removed ${formatCount(removed, 'track')}, but the playlist could not be read again afterwards. ${rest.join(' and ')} still ${left + problems === 1 ? 'waits' : 'wait'}. Select Check now.`
      } else plan.state = 'applied'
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
        ready ? `${ready} ready to apply` : '',
        byHand ? `${byHand} to remove yourself` : '',
      ].filter(Boolean)
      log(
        state,
        pair,
        [
          `${options.auto ? 'Automatically added' : 'Added'} ${formatCount(added, 'track')}, removed ${formatCount(removed, 'track')}.`,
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
        plan.state === 'failed' ? 'error' : 'success',
      )
      return { added, removed, left }
    } catch (error) {
      plan.state = 'failed'
      const reason = explain(error, 'The service stopped answering.')
      // Most reasons already end by saying to check again.
      const next = reason.includes('Check now')
        ? ''
        : ' Select Check now to see the remaining changes.'
      plan.error = `Stopped after adding ${added} and removing ${removed}. ${reason}${next}`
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
