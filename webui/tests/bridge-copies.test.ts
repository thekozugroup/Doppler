import { after, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { Match, Pair, Plan, Provider, Track } from '../lib/bridge/types.ts'
import type { MusicProvider } from '../lib/bridge/providers.ts'

// Round 12: one track listed more than once. A match is remembered for the
// recording, so the copies of a track never differ, and what a decision
// leaves on the list is what the next check lists.
const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'gamdl-copies-'))
process.env.CONFIG_DIR = directory
process.env.NODE_ENV = 'test'
const engine = await import('../lib/bridge/engine.ts')
const { normalize } = await import('../lib/bridge/matching.ts')
const { autoFrom, optionsAffectPlan } = await import('../lib/bridge/options.ts')
const { changeOptions, locked, readMemory, readState, saveMemory, saveRules, saveState } =
  await import('../lib/bridge/storage.ts')
const { PLAN_MAX_AGE_MS } = await import('../lib/bridge/types.ts')
after(() => fs.rm(directory, { recursive: true, force: true }))
beforeEach(() => fs.rm(path.join(directory, 'bridge'), { recursive: true, force: true }))

const track = (id: string, title: string, extra: Partial<Track> = {}): Track => ({
  id,
  title,
  artist: 'Artist',
  duration: 200,
  ...extra,
})
/** A service held in memory. As on Apple Music, one that cannot remove adds at the end. */
class Service implements MusicProvider {
  records: Track[]
  catalog: Track[]
  canRemove: boolean
  freeSearch: boolean
  writes: string[] = []
  /** Called by every reading of the playlist, before it answers. */
  onRead?: () => Promise<void>
  private made = 0
  constructor(apple: boolean, records: Track[], catalog: Track[] = []) {
    this.records = records
    this.catalog = catalog
    this.canRemove = !apple
    this.freeSearch = apple
  }
  async listPlaylists() {
    return []
  }
  async tracks() {
    await this.onRead?.()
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
const pairOf = (source: Provider, extra: Partial<Pair> = {}): Pair => ({
  id: 'pair',
  name: 'Mix',
  source,
  sourceId: 'source',
  destinationId: 'destination',
  sourceName: 'Mix',
  destinationName: 'Mix',
  mode: 'mirror',
  interval: 3600,
  enabled: true,
  ...extra,
})
/** Save a pair and give the two services it reads. */
async function start(
  leading: Provider,
  source: Track[],
  destination: Track[],
  catalogs: { source?: Track[]; destination?: Track[] } = {},
  extra: Partial<Pair> = {},
) {
  const from = new Service(leading === 'apple', source, catalogs.source)
  const to = new Service(leading !== 'apple', destination, catalogs.destination)
  const factory = async (provider: Provider) => (provider === leading ? from : to)
  await saveState({ pairs: [pairOf(leading, extra)], plans: [], events: [] })
  return { from, to, factory }
}
const ids = (tracks: Track[]) => tracks.map((item) => item.id)
const savedPlan = async (): Promise<Plan> => (await readState()).plans[0]
/** Each waiting entry with the recording chosen for it. */
const waiting = (plan: Plan) =>
  plan.additions.map((match) => `${match.source.entryId}>${match.target?.id ?? ''}`)
/** What the copies of a track must have in common. */
const read = (match: Match) => ({
  candidates: ids(match.candidates),
  target: match.target?.id,
  verdict: match.verdict,
  reason: match.reason,
  pickedByModel: match.pickedByModel,
})
const hits = { album: 'Greatest Hits', compilation: true }

for (const leading of ['apple', 'youtube'] as const)
  for (const auto of [undefined, 'all'] as const)
    test(`a recording found by a typed search and chosen for one copy is the one every copy gets (${leading} leads, automatic: ${auto})`, async () => {
      const { to, factory } = await start(
        leading,
        [track('sA', 'Song', { entryId: 'se1' }), track('sA', 'Song', { entryId: 'se2' })],
        [],
        {
          destination: [
            track('dA1', 'Song', { releaseDate: '1990' }),
            track('dZ', 'Zed take', { releaseDate: '1995' }),
          ],
        },
        { auto },
      )
      let plan = await engine.previewPair('pair', factory)
      assert.deepEqual(waiting(plan), ['se1>dA1', 'se2>dA1'])
      // The search is made for one copy. What it finds is listed for both.
      plan = await engine.searchMatch(plan.id, 'sA', 0, 'Zed', factory)
      assert.deepEqual(
        plan.additions.map((match) => ids(match.candidates)),
        // The chosen recording stays listed first.
        [
          ['dA1', 'dZ'],
          ['dA1', 'dZ'],
        ],
      )
      assert.deepEqual(waiting(plan), ['se1>dA1', 'se2>dA1'])
      plan = await engine.resolveMatch(plan.id, 'sA', 'dZ', 0)
      assert.deepEqual(waiting(plan), ['se1>dZ', 'se2>dZ'])
      assert.deepEqual(read(plan.additions[1]), read(plan.additions[0]))
      assert.deepEqual(await engine.applyPlan(plan.id, factory), { added: 2, removed: 0, left: 0 })
      assert.equal((await readMemory('pair')).links.sA, 'dZ')
      // No automatic run adds the recording that was not chosen, or takes
      // the chosen one away.
      for (let run = 0; run < 3; run++) {
        await engine.runScheduled('pair', factory)
        assert.deepEqual(to.writes, ['add dZ', 'add dZ'], `run ${run + 1}`)
        assert.deepEqual(ids(to.records), ['dZ', 'dZ'], `run ${run + 1}`)
      }
      plan = await savedPlan()
      assert.deepEqual([plan.additions, plan.removals, plan.unchanged], [[], [], 2])
      assert.equal((await readMemory('pair')).links.sA, 'dZ')
    })

test('a second track matched to a recording that is already there is not shown as a move of the first', async () => {
  for (const leading of ['apple', 'youtube'] as const) {
    await fs.rm(path.join(directory, 'bridge'), { recursive: true, force: true })
    // The album version and the single are one recording on the other service.
    const { to, factory } = await start(
      leading,
      [
        track('sA', 'Song', { entryId: 'se1', album: 'Album', releaseDate: '1991' }),
        track('sX', 'Other', { entryId: 'se2' }),
        track('sY', 'Third', { entryId: 'se3' }),
        track('sB', 'Song', { entryId: 'se4', album: 'Single', releaseDate: '1991' }),
      ],
      [
        track('dS', 'Song', { entryId: 'de1', album: 'Album', releaseDate: '1991' }),
        track('dX', 'Other', { entryId: 'de2' }),
        track('dY', 'Third', { entryId: 'de3' }),
      ],
      { destination: [track('dS', 'Song', { album: 'Album', releaseDate: '1991' })] },
    )
    let plan = await engine.previewPair('pair', factory)
    assert.deepEqual(waiting(plan), ['se4>dS'])
    await engine.applyPlan(plan.id, factory)
    const rows = async () => {
      const compared = engine.compare(await readMemory('pair'))
      return [
        compared.rows.map((row) => `${row.state}:${row.source?.entryId}>${row.destination?.id}`),
        compared.moved,
      ]
    }
    const inOrder = [['same:se1>dS', 'same:se2>dX', 'same:se3>dY', 'same:se4>dS'], 0]
    assert.deepEqual(await rows(), inOrder, leading)
    plan = await engine.previewPair('pair', factory)
    assert.deepEqual([plan.outOfOrder, plan.unchanged, plan.additions], [0, 4, []], leading)
    assert.deepEqual(await rows(), inOrder, leading)
    // The first entry is the first track's, the added one the second's.
    assert.deepEqual(
      engine
        .compare(await readMemory('pair'))
        .rows.map((row) => row.destinationPosition)
        .slice(0, 4),
      [1, 2, 3, 4],
    )
    assert.deepEqual(to.writes, ['add dS'])
  }
})

/** A track that shares another track's entry, and is listed a second time. */
async function sharing(extra: Partial<Pair> = {}) {
  const alpha = (id: string, album: string, more: Partial<Track> = {}) =>
    track(id, 'Alpha', { album, ...more })
  const services = await start(
    'youtube',
    [
      alpha('s1', 'First', { entryId: 'se1' }),
      alpha('l', 'Live', { entryId: 'se2' }),
      alpha('l', 'Live', { entryId: 'se3' }),
    ],
    [alpha('d1', 'First', { entryId: 'de1' })],
    {
      destination: [
        alpha('d1', 'First', { releaseDate: '1991' }),
        alpha('d2', 'Second', { releaseDate: '1992' }),
      ],
    },
    extra,
  )
  // A person chose "use the one that is there" for the live recording.
  await saveMemory('pair', {
    source: [],
    destination: [],
    links: { s1: 'd1', l: 'd1' },
    verdicts: {},
    shared: ['l'],
  })
  return services
}

test('choosing one recording, another, and the first again for a second copy of a sharing track leaves it to be added', async () => {
  const { to, factory } = await sharing()
  let plan = await engine.previewPair('pair', factory)
  assert.deepEqual([waiting(plan), plan.unchanged], [['se3>d1'], 2])
  const next = async () => {
    const listed = [waiting(plan), plan.unchanged]
    const check = await engine.previewPair('pair', factory)
    assert.deepEqual([waiting(check), check.unchanged], listed, 'the next check lists it the same')
    return check
  }
  plan = await engine.resolveMatch(plan.id, 'l', 'd1')
  assert.deepEqual([waiting(plan), plan.unchanged], [['se3>d1'], 2])
  plan = await next()
  // Another recording, which is not in the playlist: the copy that shared
  // has nothing there either, so both copies wait.
  plan = await engine.resolveMatch(plan.id, 'l', 'd2')
  assert.deepEqual([waiting(plan), plan.unchanged], [['se2>d2', 'se3>d2'], 1])
  assert.equal((await readMemory('pair')).shared, undefined)
  assert.equal(engine.compare(await readMemory('pair')).missing, 2)
  plan = await next()
  // And the first again: one copy shares, as before. The other is not
  // dropped from the list while the next check would list it.
  plan = await engine.resolveMatch(plan.id, 'l', 'd1')
  assert.deepEqual([waiting(plan), plan.unchanged], [['se3>d1'], 2])
  assert.deepEqual((await readMemory('pair')).shared, ['l'])
  plan = await next()
  await engine.applyPlan(plan.id, factory)
  for (let run = 0; run < 3; run++) await engine.runScheduled('pair', factory)
  plan = await savedPlan()
  assert.deepEqual([plan.additions, plan.unchanged, to.writes], [[], 3, ['add d1']])
})

test('an entry added for a further copy of a sharing track is not taken by a track that only looks like it', async () => {
  // Four more recordings of the song wait for a decision; the sync adds on its own.
  const { from, to, factory } = await sharing({ mode: 'add', auto: 'additions' })
  from.records.push(
    ...['se4', 'se5', 'se6'].map((entryId) => track('u', 'Alpha', { entryId, album: 'Third' })),
  )
  to.catalog = [track('d1', 'Alpha', { album: 'First' }), track('d2', 'Alpha', { album: 'First' })]
  const runs: number[] = []
  for (let run = 0; run < 3; run++) {
    const before = to.writes.length
    await engine.runScheduled('pair', factory)
    runs.push(to.writes.length - before)
  }
  // One entry for the second copy, and no further one on each run after it.
  assert.deepEqual([runs, to.writes], [[1, 0, 0], ['add d1']])
  assert.deepEqual(
    (await savedPlan()).additions.map((match) => match.source.id),
    ['u', 'u', 'u'],
  )
})

test('a share is not handed on when the replaced copy has an entry of its own', async () => {
  const alpha = (id: string, album: string, more: Partial<Track> = {}) =>
    track(id, 'Alpha', { album, ...more })
  const { from, to, factory } = await start(
    'youtube',
    [
      alpha('a', 'First', { entryId: 'se1' }),
      // The same flagged recording twice: one copy has an entry, one shares.
      alpha('l', 'Hits', { entryId: 'se2', ...hits }),
      alpha('l', 'Hits', { entryId: 'se3', ...hits }),
    ],
    [alpha('d', 'First', { entryId: 'de1' }), alpha('d', 'First', { entryId: 'de2' })],
    { source: [alpha('l2', 'Second')], destination: [alpha('d', 'First')] },
  )
  await saveMemory('pair', {
    source: [],
    destination: [],
    links: { a: 'd', l: 'd' },
    verdicts: {},
    shared: ['l'],
  })
  let plan = await engine.previewPair('pair', factory)
  assert.deepEqual([plan.additions, plan.unchanged], [[], 3])
  // The copy with an entry of its own is replaced on the leading playlist.
  const issue = plan.issues!.find((item) => item.entryId === 'se2')!
  plan = await engine.findReplacements(plan.id, issue.id, factory)
  await engine.repairIssue(plan.id, issue.id, 'l2', factory)
  plan = await engine.previewPair('pair', factory)
  const memory = await readMemory('pair')
  // Its entry goes to the recording that took its place. The other copy
  // shares as before: the share and the link are still its own.
  assert.deepEqual([memory.shared, memory.links.l, memory.links.l2], [['l'], 'd', 'd'])
  assert.deepEqual([plan.additions, plan.removals, plan.unchanged], [[], [], 3])
  assert.deepEqual(ids(from.records).sort(), ['a', 'l', 'l2'])
  assert.deepEqual(to.writes, [])
})

test('changes older than thirty minutes are not applied, by hand or by a run', async () => {
  const { to, factory } = await start(
    'youtube',
    [track('s1', 'One', { entryId: 'se1' })],
    [],
    { destination: [track('d1', 'One')] },
    { auto: 'all' },
  )
  const plan = await engine.previewPair('pair', factory)
  const age = async (ms: number) => {
    const state = await readState()
    state.plans[0].createdAt = new Date(Date.now() - ms).toISOString()
    await saveState(state)
  }
  await age(PLAN_MAX_AGE_MS + 60_000)
  for (const options of [{}, { auto: true }])
    await assert.rejects(
      engine.applyPlan(plan.id, factory, options),
      /These changes are out of date\. Select Check now, then try again\./,
    )
  assert.deepEqual([to.writes, (await savedPlan()).state], [[], 'pending'])
  // Within the half hour they are.
  await age(PLAN_MAX_AGE_MS - 60_000)
  assert.deepEqual(await engine.applyPlan(plan.id, factory), { added: 1, removed: 0, left: 0 })
})

test('a flagged recording chosen for one copy is flagged for every copy, and no run adds it', async () => {
  const { to, factory } = await start(
    'youtube',
    [track('sA', 'Song', { entryId: 'se1' }), track('sA', 'Song', { entryId: 'se2' })],
    [],
    {
      destination: [
        track('d1', 'Song', { releaseDate: '1990' }),
        track('d2', 'Song', { releaseDate: '1995', ...hits }),
      ],
    },
    { auto: 'all' },
  )
  let plan = await engine.previewPair('pair', factory)
  assert.deepEqual(
    plan.additions.map((match) => [match.target?.id, match.verdict?.status]),
    [
      ['d1', 'clean'],
      ['d1', 'clean'],
    ],
  )
  plan = await engine.resolveMatch(plan.id, 'sA', 'd2', 0)
  // The verdict is the chosen recording's, on both copies.
  assert.deepEqual(
    plan.additions.map((match) => [match.target?.id, match.verdict?.status]),
    [
      ['d2', 'suspect'],
      ['d2', 'suspect'],
    ],
  )
  assert.deepEqual(read(plan.additions[1]), read(plan.additions[0]))
  assert.notEqual(plan.additions[1].verdict, plan.additions[0].verdict)
  assert.deepEqual(await engine.applyPlan(plan.id, factory, { auto: true }), {
    added: 0,
    removed: 0,
    left: 2,
  })
  await assert.rejects(engine.applyPlan(plan.id, factory), /flagged by your library rules/)
  for (let run = 0; run < 3; run++) await engine.runScheduled('pair', factory)
  assert.deepEqual(to.writes, [])
  // Keep this recording, said for one copy, holds for both, as the next check has it.
  plan = await savedPlan()
  plan = await engine.acceptMatch(plan.id, 'sA', 1)
  assert.deepEqual(
    plan.additions.map((match) => match.verdict?.accepted),
    [true, true],
  )
  let next = await engine.previewPair('pair', factory)
  assert.deepEqual(next.additions.map(read), plan.additions.map(read))
  // Chosen away from and chosen again, it is still the one the person keeps.
  plan = await engine.resolveMatch(next.id, 'sA', 'd1', 1)
  assert.deepEqual(plan.additions.map(read), Array(2).fill(read(plan.additions[0])))
  assert.deepEqual(
    [plan.additions[0].target?.id, plan.additions[0].verdict?.status],
    ['d1', 'clean'],
  )
  plan = await engine.resolveMatch(plan.id, 'sA', 'd2', 0)
  assert.deepEqual(
    plan.additions.map((match) => [match.target?.id, match.verdict?.accepted]),
    Array(2).fill(['d2', true]),
  )
  next = await engine.previewPair('pair', factory)
  assert.deepEqual(next.additions.map(read), plan.additions.map(read))
  await engine.runScheduled('pair', factory)
  assert.deepEqual(to.writes, ['add d2', 'add d2'])
})

test('a choice for one copy of a track that waited for a decision decides every copy', async () => {
  // Two recordings nothing tells apart: the check cannot choose.
  const { to, factory } = await start(
    'youtube',
    ['se1', 'se2', 'se3'].map((entryId) => track('sB', 'Beta', { entryId })),
    [],
    { destination: [track('d1', 'Beta'), track('d2', 'Beta')] },
  )
  let plan = await engine.previewPair('pair', factory)
  assert.deepEqual(
    plan.additions.map((match) => [match.target, match.reason]),
    Array(3).fill([undefined, 'Choose the correct recording']),
  )
  plan = await engine.resolveMatch(plan.id, 'sB', 'd2', 1)
  assert.deepEqual(
    plan.additions.map((match) => [match.target?.id, match.reason, 'reason' in match]),
    Array(3).fill(['d2', undefined, false]),
  )
  assert.deepEqual(await engine.applyPlan(plan.id, factory), { added: 3, removed: 0, left: 0 })
  assert.deepEqual(to.writes, ['add d2', 'add d2', 'add d2'])
})

test('a recording the decision model moved one copy to is the recording of every copy, until a person chooses', async () => {
  const { DEFAULT_RULES } = await import('../lib/bridge/rules.ts')
  const { from, to, factory } = await start(
    'youtube',
    ['se1', 'se2', 'se3'].map((entryId) => track('sA', 'Song', { entryId })),
    [],
    {
      destination: [
        track('d1', 'Song', { releaseDate: '1995', album: 'Later' }),
        track('d2', 'Song', { releaseDate: '1990', album: 'First' }),
      ],
    },
  )
  // The model answers for the second copy only: its budget ended there.
  const verify = async (items: { track: Track; candidates: Track[] }[]) =>
    items.map((item, index) => {
      return index === 1
        ? {
            status: 'suspect' as const,
            by: 'model' as const,
            issues: ['A later release'],
            pick: item.candidates.findIndex((candidate) => candidate.id !== item.track.id),
          }
        : undefined
    })
  const state = await readState()
  const { plan: checked } = await engine.analyse(state.pairs[0], from, to, {
    memory: await readMemory('pair'),
    ai: {
      enabled: true,
      preset: 'custom',
      baseUrl: 'http://model.invalid',
      model: 'm',
      apiKey: '',
    },
    verify,
    rules: DEFAULT_RULES,
  })
  const [first] = checked.additions
  const moved = first.target!.id
  assert.deepEqual(
    checked.additions.map((match) => [
      match.target?.id,
      match.pickedByModel,
      match.verdict?.status,
    ]),
    Array(3).fill([moved, true, 'verified']),
  )
  assert.deepEqual(checked.additions.map(read), Array(3).fill(read(first)))
  // A person's choice for one copy takes the model's mark off every copy.
  state.plans = [checked]
  await saveState(state)
  const other = first.candidates.find((candidate) => candidate.id !== moved)!.id
  const plan = await engine.resolveMatch(checked.id, 'sA', other, 2)
  assert.deepEqual(
    plan.additions.map((match) => [match.target?.id, 'pickedByModel' in match, match.verdict?.by]),
    Array(3).fill([other, false, 'rules']),
  )
  void factory
})

test('a track left out is left out with every copy, and an entry a copy had is listed as the next check lists it', async () => {
  const { factory } = await start(
    'youtube',
    ['se1', 'se2', 'se3'].map((entryId) => track('sA', 'Song', { entryId })),
    [track('d1', 'Song', { entryId: 'de1' })],
    { destination: [track('d1', 'Song')] },
  )
  let plan = await engine.previewPair('pair', factory)
  assert.deepEqual([waiting(plan), plan.removals, plan.unchanged], [['se2>d1', 'se3>d1'], [], 1])
  plan = await engine.skipMatch(plan.id, 'sA', 1)
  const listed = [waiting(plan), plan.removals.map((item) => item.entryId), plan.unchanged]
  // No copy is added, and the entry the first copy had is nobody's now.
  assert.deepEqual(listed, [[], ['de1'], 0])
  const next = await engine.previewPair('pair', factory)
  assert.deepEqual(
    [waiting(next), next.removals.map((item) => item.entryId), next.unchanged],
    listed,
  )
})

test('a sharing track takes the entry it is linked to before one that only looks like it', async () => {
  const { DEFAULT_RULES } = await import('../lib/bridge/rules.ts')
  const live = track('l', 'Alpha (Live)', { entryId: 'se1' })
  const from = new Service(false, [live])
  // The track it shared with is gone from the leading playlist; the entry is
  // still there, after a recording that has the sharing track's own title.
  const to = new Service(false, [
    track('dl', 'Alpha (Live)', { entryId: 'de1' }),
    track('d', 'Alpha', { entryId: 'de2' }),
  ])
  const { plan, memory } = await engine.analyse(pairOf('youtube'), from, to, {
    memory: { source: [], destination: [], links: { l: 'd' }, verdicts: {}, shared: ['l'] },
    rules: { ...DEFAULT_RULES, flag: { ...DEFAULT_RULES.flag, live: false } },
  })
  // The entry the person chose is the track's own. The lookalike is the one left over.
  assert.deepEqual(
    [plan.additions, plan.removals.map((item) => item.entryId), plan.unchanged],
    [[], ['de1'], 1],
  )
  assert.deepEqual(
    engine.compare(memory).rows.map((row) => `${row.state}:${row.destination?.entryId}`),
    ['same:de2', 'extra:de1'],
  )
})

test('a further copy of a track gets the recording the first copy has, also when a search no longer returns it', async () => {
  // A person replaced the counterpart with a recording the search for the
  // track does not find. Then the track is listed three more times.
  const gamma = (entryId: string) => track('s', 'Gamma', { entryId })
  const { from, to, factory } = await start(
    'apple',
    [gamma('se1')],
    [track('dE', 'Epsilon', { entryId: 'de1' })],
    { destination: [track('d1', 'Gamma'), track('dE', 'Epsilon')] },
    { auto: 'all' },
  )
  await saveMemory('pair', { source: [], destination: [], links: { s: 'dE' }, verdicts: {} })
  from.records.push(gamma('se2'), gamma('se3'), gamma('se4'))
  const plan = await engine.previewPair('pair', factory)
  assert.deepEqual(waiting(plan), ['se2>dE', 'se3>dE', 'se4>dE'])
  assert.deepEqual(ids(plan.additions[0].candidates), ['dE', 'd1'])
  assert.equal('entryId' in plan.additions[0].target!, false)
  const runs: number[] = []
  for (let run = 0; run < 3; run++) {
    const before = to.writes.length
    await engine.runScheduled('pair', factory)
    runs.push(to.writes.length - before)
  }
  // Added once, and the recording the person put there is never taken away.
  assert.deepEqual(runs, [3, 0, 0])
  assert.deepEqual(ids(to.records), ['dE', 'dE', 'dE', 'dE'])
})

test('the comparison shows a track that was left out on one playlist only, and gives its entry to the track that has it', async () => {
  const memory = {
    source: [track('s1', 'Song', { entryId: 'se1' }), track('s2', 'Song', { entryId: 'se2' })],
    destination: [track('d', 'Song', { entryId: 'de1' })],
    links: { s1: 'd', s2: 'd' },
    verdicts: {},
  }
  const rows = (skipped?: string[]) =>
    engine
      .compare(memory, skipped)
      .rows.map((row) => `${row.state}:${row.source?.entryId}>${row.destination?.entryId ?? ''}`)
  assert.deepEqual(rows(), ['same:se1>de1', 'missing:se2>'])
  assert.deepEqual(rows(['s1']), ['missing:se1>', 'same:se2>de1'])
})

// --- Options -------------------------------------------------------------------

/** What the Options form does with one saved change. True when the listed changes were cleared. */
const update = (change: (pair: Pair) => void) =>
  locked(async () => {
    const state = await readState()
    const cleared = changeOptions(state, state.pairs[0], () => change(state.pairs[0]))
    await saveState(state)
    return cleared
  })
const twoChanges = () =>
  start(
    'youtube',
    [track('s1', 'One', { entryId: 'se1' }), track('s2', 'Two', { entryId: 'se2' })],
    [track('d1', 'One', { entryId: 'de1' }), track('dx', 'Extra', { entryId: 'de2' })],
    { destination: [track('d1', 'One'), track('d2', 'Two')] },
    { auto: 'all' },
  )

test('after the options of a sync change, the changes listed before are refused, whatever is asked of them', async () => {
  const { to, factory } = await twoChanges()
  const old = await engine.previewPair('pair', factory)
  assert.deepEqual([waiting(old), old.removals.map((item) => item.entryId)], [['se2>d2'], ['de2']])
  assert.equal(await update((pair) => (pair.mode = 'add')), true)
  const outOfDate = /These changes are out of date\. Select Check now, then try again\./
  const refused = async () => {
    await assert.rejects(engine.applyPlan(old.id, factory), outOfDate)
    await assert.rejects(engine.applyPlan(old.id, factory, { auto: true }), outOfDate)
    await assert.rejects(engine.resolveMatch(old.id, 's2', 'd2'), outOfDate)
    await assert.rejects(engine.skipMatch(old.id, 's2'), outOfDate)
    await assert.rejects(engine.acceptMatch(old.id, 's2'), outOfDate)
    await assert.rejects(engine.searchMatch(old.id, 's2', 0, 'Two', factory), outOfDate)
  }
  await refused()
  // Changing it back does not bring them back.
  assert.equal(await update((pair) => (pair.mode = 'mirror')), true)
  await refused()
  const state = await readState()
  assert.deepEqual(
    [state.plans, state.pairs[0].stale, state.pairs[0].skipped],
    [[], 'options', undefined],
  )
  assert.deepEqual(to.writes, [])
})

test('an automatic run of a sync whose options changed checks it again first, under the new options', async () => {
  const { to, factory } = await twoChanges()
  await engine.previewPair('pair', factory)
  // Additions only from now on: the removal that was listed must not be made.
  await update((pair) => (pair.mode = 'add'))
  assert.equal((await readState()).pairs[0].stale, 'options')
  await engine.runScheduled('pair', factory)
  const state = await readState()
  assert.deepEqual(
    [to.writes, state.pairs[0].stale, state.plans[0].removals, ids(to.records)],
    [['add d2'], undefined, [], ['d1', 'dx', 'd2']],
  )
})

test('the options of a sync are not changed while a check of it runs', async () => {
  const { from, factory } = await twoChanges()
  let release = () => {}
  let reading = () => {}
  const started = new Promise<void>((resolve) => (reading = resolve))
  from.onRead = () => {
    reading()
    return new Promise<void>((resolve) => (release = resolve))
  }
  const check = engine.previewPair('pair', factory)
  await started
  // The check holds the lock: the change is refused, not made under it.
  await assert.rejects(
    update((pair) => (pair.mode = 'add')),
    /Another check or change is still running\. Try again in a moment\./,
  )
  from.onRead = undefined
  release()
  const plan = await check
  const state = await readState()
  assert.deepEqual(
    [state.pairs[0].mode, state.pairs[0].stale, state.plans[0].id, plan.removals.length],
    ['mirror', undefined, plan.id, 1],
  )
})

test('a change of options does not replace the mark a change of rules left', async () => {
  const { DEFAULT_RULES } = await import('../lib/bridge/rules.ts')
  const { factory } = await twoChanges()
  await engine.previewPair('pair', factory)
  await locked(() => saveRules({ ...DEFAULT_RULES, blocked: ['karaoke'] }))
  assert.equal((await readState()).pairs[0].stale, 'rules')
  // Both changed since the last check. The rules are what every sync was checked under.
  assert.equal(await update((pair) => (pair.mode = 'add')), true)
  assert.equal((await readState()).pairs[0].stale, 'rules')
  // The other way round, the later change of rules is the one named.
  await engine.previewPair('pair', factory)
  await update((pair) => (pair.mode = 'mirror'))
  assert.equal((await readState()).pairs[0].stale, 'options')
  await locked(() => saveRules(DEFAULT_RULES))
  assert.equal((await readState()).pairs[0].stale, 'rules')
})

test('whether saving options clears the listed changes can be asked before saving', () => {
  const pair = pairOf('apple', { mode: 'mirror', auto: 'all', skipped: ['a'], accepted: ['b'] })
  // What the form sends when nothing was touched.
  for (const same of [
    { ...pair },
    { ...pair, name: 'Other', interval: 60, enabled: false, downloadUrl: 'https://x.example' },
    {
      mode: 'mirror' as const,
      auto: 'all' as const,
      eraCheck: true,
      skipped: ['a'],
      accepted: ['b'],
    },
  ])
    assert.equal(optionsAffectPlan(pair, same), false)
  for (const other of [
    { ...pair, mode: 'add' as const },
    { ...pair, auto: 'additions' as const },
    { ...pair, auto: undefined },
    { ...pair, eraCheck: false },
    { ...pair, skipped: undefined },
    { ...pair, accepted: [] },
  ])
    assert.equal(optionsAffectPlan(pair, other), true, JSON.stringify(other))
  // Unset and its default are the same choice.
  const plain = pairOf('apple')
  assert.equal(
    optionsAffectPlan(plain, {
      mode: 'mirror',
      auto: undefined,
      eraCheck: true,
      skipped: [],
      accepted: [],
    }),
    false,
  )
  // It is the comparison a save makes.
  for (const change of [
    (item: Pair) => (item.name = 'Renamed'),
    (item: Pair) => (item.auto = 'additions'),
    (item: Pair) => delete item.skipped,
  ]) {
    const before = structuredClone(pair)
    const after = structuredClone(pair)
    change(after)
    const state = { pairs: [structuredClone(pair)], plans: [], events: [] }
    assert.equal(
      changeOptions(state, state.pairs[0], () => change(state.pairs[0])),
      optionsAffectPlan(before, after),
    )
  }
})

test('an automatic setting that is not one of the three is an error, not "off"', () => {
  assert.deepEqual(autoFrom('additions'), { auto: 'additions' })
  assert.deepEqual(autoFrom('all'), { auto: 'all' })
  assert.deepEqual(autoFrom(null), { auto: undefined })
  for (const unknown of ['everything', 'off', '', true, false, 0, undefined, {}, ['all']])
    assert.deepEqual(autoFrom(unknown), {
      error: 'auto must be one of "additions", "all" or null.',
    })
})

test('a copy of a track does not share the entry another copy of it has', async () => {
  for (const leading of ['apple', 'youtube'] as const) {
    await fs.rm(path.join(directory, 'bridge'), { recursive: true, force: true })
    const { to, factory } = await start(
      leading,
      [track('sA', 'Song', { entryId: 'se1' }), track('sA', 'Song', { entryId: 'se2' })],
      [track('d1', 'Song', { entryId: 'de1' })],
      { destination: [track('d1', 'Song')] },
    )
    let plan = await engine.previewPair('pair', factory)
    assert.deepEqual([waiting(plan), plan.unchanged], [['se2>d1'], 1])
    // "Use the one that is there" means another track's entry. This one is
    // the first copy's: the playlist lists the track twice, so one is added.
    plan = await engine.resolveMatch(plan.id, 'sA', 'd1', 0)
    assert.deepEqual([waiting(plan), plan.unchanged], [['se2>d1'], 1])
    assert.equal((await readMemory('pair')).shared, undefined)
    const next = await engine.previewPair('pair', factory)
    assert.deepEqual([waiting(next), next.unchanged], [['se2>d1'], 1])
    await engine.applyPlan(next.id, factory)
    assert.deepEqual([to.writes, ids(to.records)], [['add d1'], ['d1', 'd1']])
  }
})

test('a further copy of a sharing track leaves the track it shares with its entry', async () => {
  const { DEFAULT_RULES } = await import('../lib/bridge/rules.ts')
  // The first track has the entry by its looks alone: nothing links it.
  const from = new Service(false, [
    track('a', 'Alpha', { entryId: 'se1' }),
    track('l', 'Alpha (Live)', { entryId: 'se2' }),
    track('l', 'Alpha (Live)', { entryId: 'se3' }),
  ])
  const to = new Service(false, [track('d', 'Alpha', { entryId: 'de1' })], [track('d', 'Alpha')])
  const { plan, memory } = await engine.analyse(pairOf('youtube'), from, to, {
    memory: { source: [], destination: [], links: { l: 'd' }, verdicts: {}, shared: ['l'] },
    rules: { ...DEFAULT_RULES, flag: { ...DEFAULT_RULES.flag, live: false } },
  })
  assert.deepEqual([waiting(plan), plan.removals, plan.unchanged], [['se3>d'], [], 2])
  assert.deepEqual(
    engine.compare(memory).rows.map((row) => `${row.state}:${row.source?.entryId}`),
    ['same:se1', 'same:se2', 'missing:se3'],
  )
})

test('an entry a choice sets free goes to the track that waits for its recording, as a check gives it', async () => {
  const { to, factory } = await start(
    'youtube',
    [
      track('a', 'Song', { entryId: 'se1' }),
      track('a', 'Song', { entryId: 'se2' }),
      track('b', 'Song', { entryId: 'se3', album: 'Single' }),
    ],
    // The playlist holds the recording under a title of its own, so only
    // the recording itself says that it is the one.
    [track('t', 'Song (Official Video) 4K', { entryId: 'de1', artist: 'ArtistVEVO' })],
    {
      destination: [
        track('t', 'Song', { releaseDate: '1990' }),
        track('x', 'Song', { releaseDate: '1995' }),
      ],
    },
  )
  // A person once chose the recording that is there for the first track.
  await saveMemory('pair', { source: [], destination: [], links: { a: 't' }, verdicts: {} })
  let plan = await engine.previewPair('pair', factory)
  assert.deepEqual([waiting(plan), plan.unchanged], [['se2>t', 'se3>t'], 1])
  // Now another one is chosen for it: the entry is nobody's, and the track
  // that waits for exactly that recording has it. Nothing is removed.
  plan = await engine.resolveMatch(plan.id, 'a', 'x', 0)
  const listed = [waiting(plan), plan.removals, plan.unmatchedDestination, plan.unchanged]
  assert.deepEqual(listed, [['se1>x', 'se2>x'], [], [], 1])
  const memory = await readMemory('pair')
  assert.deepEqual([memory.links.a, memory.links.b], ['x', 't'])
  const next = await engine.previewPair('pair', factory)
  assert.deepEqual(
    [waiting(next), next.removals, next.unmatchedDestination, next.unchanged],
    listed,
  )
  await engine.applyPlan(next.id, factory)
  assert.deepEqual(
    [to.writes, ids(to.records).sort()],
    [
      ['add x', 'add x'],
      ['t', 'x', 'x'],
    ],
  )
})

test('the copies of a track never share an entry among themselves, whichever track has the entry', async () => {
  const { factory } = await start(
    'youtube',
    [
      track('e', 'Epsilon', { entryId: 'se1' }),
      track('e', 'Epsilon', { entryId: 'se2' }),
      track('b', 'Beta', { entryId: 'se3' }),
      track('b', 'Beta', { entryId: 'se4' }),
    ],
    [track('d1', 'Epsilon (Official Video) 4K', { entryId: 'de1', artist: 'ArtistVEVO' })],
    {
      destination: [
        track('d1', 'Epsilon', { releaseDate: '1991' }),
        track('d2', 'Epsilon', { releaseDate: '1992' }),
      ],
    },
  )
  // The second track is remembered as sharing the one entry, but no other
  // track has it: its first copy has the entry and its second is to add. For
  // the first track, a person chose a recording that is not in the playlist.
  await saveMemory('pair', {
    source: [],
    destination: [],
    links: { e: 'd2', b: 'd1' },
    verdicts: {},
    shared: ['b'],
  })
  let plan = await engine.previewPair('pair', factory)
  assert.deepEqual([waiting(plan), plan.unchanged], [['se1>d2', 'se2>d2', 'se4>d1'], 1])
  // Now the first track is to use the entry too. One copy of one track has
  // the entry and one copy of the other shares it: only one copy of a track
  // shares, and never with a copy of itself. The other two are to add.
  plan = await engine.resolveMatch(plan.id, 'e', 'd1', 1)
  const listed = [waiting(plan), plan.removals, plan.unchanged]
  assert.deepEqual(listed, [['se2>d1', 'se4>d1'], [], 2])
  assert.deepEqual((await readMemory('pair')).shared, ['b', 'e'])
  const compared = engine.compare(await readMemory('pair'))
  assert.deepEqual(
    compared.rows.filter((row) => row.state === 'missing').map((row) => row.source?.entryId),
    ['se2', 'se4'],
  )
  const next = await engine.previewPair('pair', factory)
  assert.deepEqual([waiting(next), next.removals, next.unchanged], listed)
})
