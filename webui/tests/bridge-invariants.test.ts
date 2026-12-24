import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { Match, Pair, Plan, Track } from '../lib/bridge/types.ts'
import type { MusicProvider } from '../lib/bridge/providers.ts'
import type { Memory } from '../lib/bridge/storage.ts'

/*
 * The one rule every reading of a pair follows, held over random playlists:
 * what a check counts as there is what the comparison shows as there, a
 * check of playlists that did not change proposes nothing new, and nothing
 * but a replacement a person asked for ever writes to the leading playlist.
 */
const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'gamdl-invariants-'))
process.env.CONFIG_DIR = directory
process.env.NODE_ENV = 'test'
const engine = await import('../lib/bridge/engine.ts')
const { normalize } = await import('../lib/bridge/matching.ts')
const { readMemory, readState, saveState } = await import('../lib/bridge/storage.ts')
after(() => fs.rm(directory, { recursive: true, force: true }))

/** A small deterministic generator (mulberry32), so a failure names a seed that repeats it. */
function random(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** A service held in memory. Like Apple Music, one that cannot remove adds at the end only. */
class Service implements MusicProvider {
  records: Track[]
  catalog: Track[]
  canRemove: boolean
  freeSearch: boolean
  writes: string[] = []
  private made = 0
  constructor(records: Track[], catalog: Track[], canRemove: boolean) {
    this.records = records
    this.catalog = catalog
    this.canRemove = canRemove
    this.freeSearch = !canRemove
  }
  async listPlaylists() {
    return []
  }
  async tracks() {
    return this.records.map((item) => ({ ...item }))
  }
  async search(wanted: Track) {
    return this.catalog
      .filter((item) => normalize(item.title) === normalize(wanted.title))
      .map((item) => ({ ...item }))
  }
  async searchText(words: string) {
    return this.catalog
      .filter((item) => normalize(item.title).includes(normalize(words)))
      .map((item) => ({ ...item }))
  }
  async add(_id: string, target: Track, position?: number) {
    this.writes.push(`add ${target.id}`)
    const entry = { ...target, entryId: `new${++this.made}-${target.id}` }
    if (position === undefined || !this.canRemove) this.records.push(entry)
    else this.records.splice(position, 0, entry)
  }
  async remove(_id: string, target: Track) {
    assert.ok(this.canRemove, 'a removal was sent to a service that cannot remove')
    this.writes.push(`remove ${target.entryId}`)
    this.records = this.records.filter((item) => item.entryId !== target.entryId)
  }
}

// Seven songs, two recordings of each on either service. They are told apart
// by album; one song has two recordings nothing tells apart, so it waits for
// a decision; one is a compilation, which the library rules flag; one reads
// under a video title in the playlist; one carries a recording code.
const SONGS = ['Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon', 'Alpha (Live)', 'Zeta']
const sourcePool: Track[] = []
const destinationPool: Track[] = []
SONGS.forEach((title, song) => {
  for (const copy of [1, 2]) {
    const isrc = title === 'Zeta' ? { isrc: `ISRCZ${copy}` } : {}
    sourcePool.push({
      id: `s${song}${copy}`,
      title,
      artist: 'Artist',
      duration: 200,
      album: `Album${copy}`,
      ...isrc,
    })
    destinationPool.push({
      id: `d${song}${copy}`,
      title,
      artist: 'Artist',
      duration: 200,
      album: song === 2 && copy === 2 ? 'Greatest Hits' : `Album${copy}`,
      ...(song === 1 ? {} : { releaseDate: String(1990 + copy) }),
      ...(song === 2 && copy === 2 ? { compilation: true } : {}),
      ...isrc,
    })
  }
})
const AS_LISTED: Record<string, Partial<Track>> = {
  d41: { title: 'Epsilon Official Vid 4K', artist: 'SomeVEVO' },
}

interface World {
  pair: Pair
  source: Service
  destination: Service
  pick: <T>(items: T[]) => T
  int: (below: number) => number
  chance: () => number
  entry: (track: Track, side: 's' | 'd') => Track
}
function world(seed: number): World {
  const chance = random(seed * 7919 + 13)
  const int = (below: number) => Math.floor(chance() * below)
  const pick = <T>(items: T[]) => items[int(items.length)]
  let entries = 0
  const entry = (track: Track, side: 's' | 'd'): Track => ({
    ...track,
    ...(side === 'd' ? AS_LISTED[track.id] : {}),
    entryId: `${side}e${++entries}`,
  })
  const appleLeads = chance() < 0.5
  const pair: Pair = {
    id: 'pair',
    name: 'Mix',
    source: appleLeads ? 'apple' : 'youtube',
    sourceId: 'source',
    destinationId: 'destination',
    sourceName: 'Mix',
    destinationName: 'Mix',
    mode: pick(['mirror', 'add'] as const),
    interval: 3600,
    enabled: true,
    auto: pick([undefined, 'additions', 'all'] as const),
  }
  const source = new Service(
    Array.from({ length: int(6) }, () => entry(pick(sourcePool), 's')),
    sourcePool,
    !appleLeads,
  )
  const destination = new Service(
    Array.from({ length: int(6) }, () => entry(pick(destinationPool), 'd')),
    destinationPool,
    appleLeads,
  )
  return { pair, source, destination, pick, int, chance, entry }
}
/**
 * What a person does in a service's own app: remove, add, move, add a second
 * copy, or the service withdraws. True when an entry was withdrawn.
 */
function change(w: World): boolean {
  const onSource = w.chance() < 0.5
  const service = onSource ? w.source : w.destination
  const side = onSource ? 's' : 'd'
  const { records } = service
  const kind = w.int(5)
  if (kind === 0 && records.length) records.splice(w.int(records.length), 1)
  else if (kind === 1)
    records.splice(
      w.int(records.length + 1),
      0,
      w.entry(w.pick(onSource ? sourcePool : destinationPool), side),
    )
  else if (kind === 2 && records.length > 1) {
    const a = w.int(records.length)
    const b = w.int(records.length)
    ;[records[a], records[b]] = [records[b], records[a]]
  } else if (kind === 3 && records.length)
    records.splice(w.int(records.length + 1), 0, w.entry(w.pick(records), side))
  else if (records.length) {
    const at = w.int(records.length)
    const track = records[at]
    records[at] =
      w.chance() < 0.5
        ? { ...track, unavailable: true }
        : {
            id: track.id,
            title: 'Deleted video',
            artist: '',
            entryId: track.entryId,
            unavailable: true,
          }
    return true
  }
  return false
}

/** How many random playlists the test of repeated tracks goes through. */
const SEEDS = Number(process.env.COPIES_SEEDS) || 120
const FROM = Number(process.env.COPIES_FROM) || 2000
const sorted = (ids: Array<string | undefined>) => [...ids].sort()
/** The check and the comparison say the same about which tracks are on both playlists. */
function agree(plan: Plan, memory: Memory, about: string, skipped: string[] = []): void {
  // A track a person left out is not to add, though it is on one playlist only.
  const rows = engine
    .compare(memory, skipped)
    .rows.filter((row) => row.source && !skipped.includes(row.source.id))
  assert.deepEqual(
    sorted(plan.additions.map((match) => match.source.id)),
    sorted(rows.filter((row) => row.state === 'missing').map((row) => row.source?.id)),
    `${about}: the tracks to add are the tracks the comparison shows as missing`,
  )
  assert.equal(
    plan.unchanged,
    rows.filter((row) => row.state !== 'missing').length,
    `${about}: the tracks counted as there are the ones the comparison shows on both`,
  )
}
const additionIds = (plan: Plan) => sorted(plan.additions.map((match) => match.source.id))

test('over random playlists, a check and the comparison agree, and a second check proposes nothing new', async () => {
  const seen = { additions: 0, unchanged: 0 }
  for (let seed = 0; seed < 300; seed++) {
    const w = world(seed)
    let memory: Memory | undefined
    for (let step = 0; step < 5; step++) {
      const about = `seed ${seed}, step ${step}`
      const first = await engine.analyse(w.pair, w.source, w.destination, { memory })
      agree(first.plan, first.memory, about)
      seen.additions += first.plan.additions.length
      seen.unchanged += first.plan.unchanged
      // The same playlists read again: nothing new, and nothing searched twice.
      const second = await engine.analyse(w.pair, w.source, w.destination, {
        memory: first.memory,
      })
      agree(second.plan, second.memory, `${about}, read again`)
      assert.deepEqual(additionIds(second.plan), additionIds(first.plan), about)
      assert.equal(second.plan.unchanged, first.plan.unchanged, about)
      memory = second.memory
      change(w)
      if (w.chance() < 0.5) change(w)
    }
    assert.deepEqual(w.source.writes, [], `seed ${seed}`)
    assert.deepEqual(w.destination.writes, [], `seed ${seed}`)
  }
  // The playlists were not empty ones that agree about nothing.
  assert.ok(seen.additions > 500 && seen.unchanged > 500, JSON.stringify(seen))
})

test('over random playlists, applying never writes to the leading playlist, and what was added is not proposed again', async () => {
  const seen = { added: 0, shared: 0, withdrawn: 0, replaced: { source: 0, destination: 0 } }
  for (let seed = 1000; seed < 1048; seed++) {
    const w = world(seed)
    const factory = async (provider: string) =>
      provider === w.pair.source ? w.source : w.destination
    await fs.rm(path.join(directory, 'bridge'), { recursive: true, force: true })
    await saveState({ pairs: [w.pair], plans: [], events: [] })
    /** What replacements a person asked for wrote to the leading playlist. */
    const asked: string[] = []
    for (let step = 0; step < 2; step++) {
      const about = `seed ${seed}, step ${step}`
      let plan = await engine.previewPair(w.pair.id, factory)
      agree(plan, await readMemory(w.pair.id), about)
      // A person replaces a problem track with one of the recordings found
      // for it, on either playlist. Nothing else writes to the leading one.
      if (plan.issues?.length && w.chance() < 0.6) {
        const issue = w.pick(plan.issues)
        const found = await engine.findReplacements(plan.id, issue.id, factory).catch(() => null)
        const candidates = found?.issues?.find((item) => item.id === issue.id)?.candidates || []
        if (found && candidates.length) {
          const before = w.source.writes.length
          const result = await engine
            .repairIssue(found.id, issue.id, w.pick(candidates).id, factory)
            .catch(() => null)
          asked.push(...w.source.writes.slice(before))
          if (result) seen.replaced[issue.side]++
          if (result?.plan)
            agree(result.plan, await readMemory(w.pair.id), `${about}, after a replacement`)
          plan = await engine.previewPair(w.pair.id, factory)
          agree(plan, await readMemory(w.pair.id), `${about}, checked after a replacement`)
        }
      }
      // A person chooses a recording, which may be one that is already there.
      const open = plan.additions.filter((match) => match.candidates.length)
      if (open.length && w.chance() < 0.5) {
        const match = w.pick(open)
        plan = await engine.resolveMatch(plan.id, match.source.id, w.pick(match.candidates).id)
        const memory = await readMemory(w.pair.id)
        agree(plan, memory, `${about}, after choosing a recording`)
        seen.shared += memory.shared?.length || 0
      }
      // By hand, by the watcher, or not at all.
      const how = w.int(3)
      const applied =
        how === 0
          ? await engine.applyPlan(plan.id, factory).catch(() => null)
          : how === 1
            ? await engine.applyPlan(plan.id, factory, { auto: true }).catch(() => null)
            : null
      seen.added += applied?.added || 0
      // The playlists as they are now, checked twice.
      const left = (await readState()).plans[0]
      plan = await engine.previewPair(w.pair.id, factory)
      agree(plan, await readMemory(w.pair.id), `${about}, after applying`)
      if (applied && left)
        // Every track still to add was already waiting: none came back.
        assert.deepEqual(additionIds(plan), additionIds(left), about)
      const again = await engine.previewPair(w.pair.id, factory)
      assert.deepEqual(additionIds(again), additionIds(plan), about)
      if (change(w)) seen.withdrawn++
    }
    // Left alone, an automatic sync stops writing after its first run.
    await engine.runScheduled(w.pair.id, factory).catch(() => undefined)
    const settled = w.destination.writes.length
    for (let run = 0; run < 2; run++)
      await engine.runScheduled(w.pair.id, factory).catch(() => undefined)
    assert.equal(w.destination.writes.length, settled, `seed ${seed}: a later run wrote again`)
    assert.deepEqual(w.source.writes, asked, `seed ${seed}`)
  }
  assert.ok(
    seen.added > 20 &&
      seen.shared > 0 &&
      seen.withdrawn > 3 &&
      seen.replaced.source > 3 &&
      seen.replaced.destination > 3,
    JSON.stringify(seen),
  )
})

/** Every copy of one track that waits to be added reads the same. */
function copiesAgree(plan: Plan, about: string): void {
  const read = (match: Match) => ({
    candidates: match.candidates.map((item) => item.id),
    target: match.target?.id,
    verdict: match.verdict,
    reason: match.reason,
    pickedByModel: match.pickedByModel,
  })
  const first = new Map<string, Match>()
  for (const match of plan.additions) {
    const lead = first.get(match.source.id)
    if (!lead) first.set(match.source.id, match)
    else assert.deepEqual(read(match), read(lead), `${about}: copies of ${match.source.id} differ`)
  }
}
/**
 * What a list of changes would write: each waiting entry with its recording,
 * and each removal. For a track that is not in `known`, the entry alone.
 */
const writesOf = (plan: Plan, known: Set<string>) => ({
  additions: sorted(
    plan.additions.map(
      (match) => `${match.source.entryId}>${known.has(match.source.id) ? match.target?.id : 'any'}`,
    ),
  ),
  removals: sorted(plan.removals.map((item) => item.entryId)),
  unchanged: plan.unchanged,
})

test('over playlists that list a track several times, the copies never differ, a choice leaves the list the next check makes, and no run takes away what a person chose', async () => {
  const seen = {
    copies: 0,
    searched: 0,
    chosen: 0,
    shared: 0,
    kept: 0,
    skipped: 0,
    added: 0,
    slow: 0,
  }
  for (let seed = FROM; seed < FROM + SEEDS; seed++) {
    const w = world(seed)
    // One to three tracks, each listed up to four times, in any order.
    const listed = Array.from({ length: 1 + w.int(3) }, () => w.pick(sourcePool)).flatMap((track) =>
      Array.from({ length: 1 + w.int(4) }, () => track),
    )
    w.source.records = listed
      .map((track) => ({ track, at: w.chance() }))
      .sort((a, b) => a.at - b.at)
      .map((item) => w.entry(item.track, 's'))
    const factory = async (provider: string) =>
      provider === w.pair.source ? w.source : w.destination
    await fs.rm(path.join(directory, 'bridge'), { recursive: true, force: true })
    await saveState({ pairs: [w.pair], plans: [], events: [] })
    const leftOut = async () => (await readState()).pairs[0].skipped || []
    /** The recording a person last chose for a track: source id → recording id. */
    const chosen = new Map<string, string>()
    for (let step = 0; step < 3; step++) {
      let plan = await engine.previewPair(w.pair.id, factory)
      for (let decision = 0; decision < 3; decision++) {
        const about = `seed ${seed}, step ${step}, decision ${decision}`
        copiesAgree(plan, about)
        agree(plan, await readMemory(w.pair.id), about, await leftOut())
        if (!plan.additions.length) break
        const waits = new Set(plan.additions.map((item) => item.source.id))
        const at = w.int(plan.additions.length)
        const match = plan.additions[at]
        const id = match.source.id
        if (plan.additions.filter((item) => item.source.id === id).length > 1) seen.copies++
        const what = w.int(8)
        if (what < 3) {
          // Search for one copy: for words a person typed, or wider.
          const words = what === 0 ? undefined : w.pick(SONGS).split(' ')[0]
          plan = await engine.searchMatch(plan.id, id, at, words, factory)
          seen.searched++
          copiesAgree(plan, `${about}, after a search`)
          continue
        }
        if (what < 6 && match.candidates.length) {
          const target = w.pick(match.candidates).id
          plan = await engine.resolveMatch(plan.id, id, target, at)
          chosen.set(id, target)
          seen.chosen++
          seen.shared += (await readMemory(w.pair.id)).shared?.length || 0
        } else if (what === 6 && match.target && match.verdict?.status === 'suspect') {
          plan = await engine.acceptMatch(plan.id, id, at)
          seen.kept++
        } else if (what === 7 && w.chance() < 0.3) {
          plan = await engine.skipMatch(plan.id, id, at)
          chosen.delete(id)
          seen.skipped++
        } else continue
        copiesAgree(plan, `${about}, after a decision`)
        agree(plan, await readMemory(w.pair.id), `${about}, after a decision`, await leftOut())
        // The playlists did not change, so the next check lists what the
        // decision left: the same entries with the same recordings.
        // A track that lost its entry to the decision was not searched for
        // yet: it is listed, with the recording it had until a check searches.
        const left = writesOf(plan, waits)
        plan = await engine.previewPair(w.pair.id, factory)
        assert.deepEqual(
          writesOf(plan, waits),
          left,
          `${about}: the next check lists something else`,
        )
      }
      const how = w.int(3)
      const applied =
        how === 0
          ? await engine.applyPlan(plan.id, factory).catch(() => null)
          : how === 1
            ? await engine.applyPlan(plan.id, factory, { auto: true }).catch(() => null)
            : null
      seen.added += applied?.added || 0
      // Between checks, a further copy is listed, or one is taken off.
      const { records } = w.source
      if (records.length && w.chance() < 0.5)
        records.splice(w.int(records.length + 1), 0, w.entry(w.pick(records), 's'))
      else if (records.length > 1 && w.chance() < 0.3) records.splice(w.int(records.length), 1)
    }
    // Left alone, the automatic runs settle, and take nothing away that a
    // person chose for a track the leading playlist still lists.
    const memory = await readMemory(w.pair.id)
    const skipped = new Set(await leftOut())
    const standing = [...chosen].filter(
      ([id, target]) =>
        memory.links[id] === target &&
        !skipped.has(id) &&
        w.source.records.some((item) => item.id === id),
    )
    const holding = (target: string) =>
      w.destination.records.filter((item) => item.id === target).length
    const before = new Map(standing.map(([, target]) => [target, holding(target)]))
    const runs: number[] = []
    for (let run = 0; run < 3; run++) {
      const wrote = w.destination.writes.length
      await engine.runScheduled(w.pair.id, factory).catch(() => undefined)
      runs.push(w.destination.writes.length - wrote)
    }
    // An entry added for one track can be the one another track is linked
    // to, which then gives up a lookalike: the second run may still write.
    // The one case in which a third does: the copies of a track had entries
    // that only look like the recording a person chose for it, and another
    // track fits those too. Each run then adds the chosen recording for the
    // copies that lost theirs, until every copy has it. Nothing else is
    // written, and it ends before there is a run for every copy.
    const third = w.destination.writes.length - runs[2]
    while (runs.at(-1) && runs.length < w.source.records.length + 3) {
      const wrote = w.destination.writes.length
      await engine.runScheduled(w.pair.id, factory).catch(() => undefined)
      runs.push(w.destination.writes.length - wrote)
    }
    if (runs.length > 3) seen.slow++
    const remembered = new Set(Object.values((await readMemory(w.pair.id)).links))
    for (const write of w.destination.writes.slice(third))
      assert.ok(
        write.startsWith('add ') && remembered.has(write.slice(4)),
        `seed ${seed}: a late run wrote ${write} (${runs})`,
      )
    assert.equal(runs.at(-1), 0, `seed ${seed}: the runs do not settle (${runs})`)
    const shared = new Set((await readMemory(w.pair.id)).shared || [])
    for (const [id, target] of standing) {
      if (holding(target) >= before.get(target)!) continue
      // An entry of the chosen recording went: only a spare one may.
      const needed = shared.has(id) ? 1 : w.source.records.filter((item) => item.id === id).length
      assert.ok(
        holding(target) >= needed,
        `seed ${seed}: a run removed ${target}, which was chosen for ${id}`,
      )
    }
    assert.deepEqual(w.source.writes, [], `seed ${seed}`)
  }
  assert.ok(
    seen.copies > 100 &&
      seen.searched > 50 &&
      seen.chosen > 100 &&
      seen.shared > 0 &&
      seen.kept > 0 &&
      seen.skipped > 0 &&
      seen.added > 50,
    JSON.stringify(seen),
  )
  // It is rare: not once in the seeds that are run by default.
  assert.ok(seen.slow * 500 <= SEEDS, JSON.stringify(seen))
})
