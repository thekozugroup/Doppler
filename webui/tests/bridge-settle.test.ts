import { after, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { Pair, Plan, Provider, Track } from '../lib/bridge/types.ts'
import type { MusicProvider } from '../lib/bridge/providers.ts'
import type { Memory } from '../lib/bridge/storage.ts'

// Round 13: what a decision leaves on the list is what the next check lists,
// also around entries that wait to be removed by hand, held removals and a
// lost memory; and a replacement or a model's answer for one copy of a track
// never adds the wrong recording.
const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'gamdl-settle-'))
process.env.CONFIG_DIR = directory
process.env.NODE_ENV = 'test'
const engine = await import('../lib/bridge/engine.ts')
const { normalize } = await import('../lib/bridge/matching.ts')
const { DEFAULT_RULES } = await import('../lib/bridge/rules.ts')
const { readMemory, readState, removeMemory, saveMemory, saveState } =
  await import('../lib/bridge/storage.ts')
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
/** Save a pair, and what is remembered of it, and give the two services it reads. */
async function start(
  leading: Provider,
  source: Track[],
  destination: Track[],
  catalogs: { source?: Track[]; destination?: Track[] } = {},
  extra: Partial<Pair> = {},
  memory: Partial<Memory> = {},
) {
  const from = new Service(leading === 'apple', source, catalogs.source)
  const to = new Service(leading !== 'apple', destination, catalogs.destination)
  const factory = async (provider: Provider) => (provider === leading ? from : to)
  await saveState({ pairs: [pairOf(leading, extra)], plans: [], events: [] })
  if (Object.keys(memory).length)
    await saveMemory('pair', { source: [], destination: [], links: {}, verdicts: {}, ...memory })
  return { from, to, factory }
}
const ids = (tracks: Track[]) => tracks.map((item) => item.id)
/** Each waiting entry with the recording chosen for it. */
const waiting = (plan: Plan) =>
  plan.additions.map((match) => `${match.source.entryId}>${match.target?.id ?? ''}`)
/** Everything a decision may change on the list. */
const listed = (plan: Plan) => ({
  additions: plan.additions.map((match) => [
    match.source.entryId,
    match.target?.id,
    match.verdict?.status,
    match.verdict?.accepted,
  ]),
  removals: plan.removals
    .map((item) => `${item.entryId}${item.replaced ? ' replaced' : ''}`)
    .sort(),
  leftOver: plan.unmatchedDestination.map((item) => item.entryId).sort(),
  unchanged: plan.unchanged,
  held: plan.removalsHeld,
  blocked: plan.blocked,
})
/** The list a decision left is the list the next check makes. */
async function sameAsNextCheck(plan: Plan, factory: (provider: Provider) => Promise<Service>) {
  const next = await engine.previewPair('pair', factory)
  assert.deepEqual(listed(next), listed(plan))
  return next
}
const now = () => new Date().toISOString()
const hits = { album: 'Greatest Hits', compilation: true }

// --- A replacement that is another song ------------------------------------------

for (const leading of ['apple', 'youtube'] as const)
  for (const gone of ['second', 'first'] as const)
    test(`a copy of a track replaced with another song adds that song, and never the old one again (${leading} leads, the ${gone} copy is replaced)`, async () => {
      const delta = (entryId: string, extra: Partial<Track> = {}) =>
        track('sD', 'Delta', { entryId, ...extra })
      const { from, to, factory } = await start(
        leading,
        [delta('se1')],
        [],
        {
          source: [track('sD', 'Delta'), track('sB', 'Beta')],
          destination: [track('dD', 'Delta'), track('dB', 'Beta')],
        },
        { auto: 'all', mode: 'add' },
      )
      const first = await engine.previewPair('pair', factory)
      await engine.applyPlan(first.id, factory)
      assert.deepEqual(to.writes, ['add dD'])
      // The track is listed a second time, and one of its entries is withdrawn.
      from.records =
        gone === 'second'
          ? [delta('se1'), delta('se2', { unavailable: true })]
          : [delta('se1', { unavailable: true }), delta('se2')]
      to.writes = []
      const plan = await engine.previewPair('pair', factory)
      const issue = plan.issues!.find((item) => item.kind === 'unavailable')!
      // The person searches for another song and puts it in the entry's place.
      const found = await engine.findReplacements(plan.id, issue.id, factory, 'Beta')
      const result = await engine.repairIssue(found.id, issue.id, 'sB', factory)
      // The link of the copy that stays is not handed on to the other song.
      const memory = await readMemory('pair')
      assert.deepEqual([memory.links.sD, memory.links.sB], ['dD', undefined])
      assert.deepEqual(
        result.plan!.additions.map((match) => `${match.source.id}>${match.target?.id}`),
        ['sB>dB'],
      )
      for (let run = 0; run < 3; run++) {
        await engine.runScheduled('pair', factory)
        assert.deepEqual(to.writes, ['add dB'], `run ${run + 1}`)
        assert.deepEqual(ids(to.records), ['dD', 'dB'], `run ${run + 1}`)
      }
    })

// --- The decision model and the copies of a track ----------------------------------

test('the decision model’s doubt about one copy of a track holds every copy, whichever copy it answers for first', async () => {
  const ok = { status: 'verified' as const, by: 'model' as const, issues: [] }
  const doubt = { status: 'suspect' as const, by: 'model' as const, issues: ['Re-recording'] }
  for (const answers of [
    [ok, doubt, ok],
    [doubt, ok, ok],
    [undefined, doubt, ok],
    [undefined, ok, doubt],
  ]) {
    await fs.rm(path.join(directory, 'bridge'), { recursive: true, force: true })
    const { from, to, factory } = await start(
      'youtube',
      ['se1', 'se2', 'se3'].map((entryId) => track('sA', 'Song', { entryId })),
      [],
      { destination: [track('d1', 'Song', { releaseDate: '1990' })] },
      { auto: 'all' },
    )
    const state = await readState()
    const { plan, memory } = await engine.analyse(state.pairs[0], from, to, {
      memory: await readMemory('pair'),
      ai: {
        enabled: true,
        preset: 'custom',
        baseUrl: 'http://model.invalid',
        model: 'm',
        apiKey: '',
      },
      verify: async (items) => items.map((_, index) => answers[index]),
      rules: DEFAULT_RULES,
    })
    const order = answers.map((answer) => answer?.status ?? 'none').join(', ')
    assert.deepEqual(
      plan.additions.map((match) => [match.target?.id, match.verdict?.status, match.verdict?.by]),
      Array(3).fill(['d1', 'suspect', 'model']),
      order,
    )
    // No automatic run adds any of the copies.
    state.plans = [plan]
    await saveMemory('pair', memory)
    await saveState(state)
    assert.deepEqual(
      await engine.applyPlan(plan.id, factory, { auto: true }),
      { added: 0, removed: 0, left: 3 },
      order,
    )
    assert.deepEqual(to.writes, [], order)
  }
})

// --- Keep this recording ----------------------------------------------------------

test('keeping a flagged recording keeps it for every track that waits for that recording, as the next check has it', async () => {
  const { to, factory } = await start(
    'youtube',
    [
      track('a', 'Song', { entryId: 'se1', album: 'Album' }),
      track('b', 'Song', { entryId: 'se2', album: 'Single' }),
    ],
    [],
    { destination: [track('d', 'Song', hits)] },
  )
  let plan = await engine.previewPair('pair', factory)
  assert.deepEqual(listed(plan).additions, [
    ['se1', 'd', 'suspect', undefined],
    ['se2', 'd', 'suspect', undefined],
  ])
  const shown = plan.id
  plan = await engine.acceptMatch(plan.id, 'a', 0)
  // The list changed, so what was shown before can no longer be applied.
  assert.notEqual(plan.id, shown)
  await assert.rejects(engine.applyPlan(shown, factory), /out of date/)
  assert.deepEqual(listed(plan).additions, [
    ['se1', 'd', 'suspect', true],
    ['se2', 'd', 'suspect', true],
  ])
  const next = await sameAsNextCheck(plan, factory)
  assert.deepEqual(await engine.applyPlan(next.id, factory), { added: 2, removed: 0, left: 0 })
  assert.deepEqual(to.writes, ['add d', 'add d'])
})

// --- What a decision leaves is what the next check lists ---------------------------

test('an old entry that waits to be removed from the playlist copied from asks for nothing after a choice', async () => {
  // Apple Music leads, so the entry a person replaced is still listed there.
  const { factory } = await start(
    'apple',
    [
      track('x', 'Song', { entryId: 'se1' }),
      track('x', 'Song', { entryId: 'se2' }),
      track('r', 'Other', { entryId: 'se3' }),
    ],
    [],
    {
      destination: [
        track('d1', 'Song', { releaseDate: '1990' }),
        track('d2', 'Song', { releaseDate: '1995' }),
        track('dr', 'Other'),
      ],
    },
    { mode: 'add' },
    { replaced: [{ side: 'source', entryId: 'se1', id: 'x', by: 'r', at: now() }] },
  )
  let plan = await engine.previewPair('pair', factory)
  assert.deepEqual(waiting(plan), ['se2>d1', 'se3>dr'])
  plan = await engine.resolveMatch(plan.id, 'x', 'd2', 0)
  assert.deepEqual(waiting(plan), ['se2>d2', 'se3>dr'])
  await sameAsNextCheck(plan, factory)
})

test('a dead entry nobody can name asks for nothing after a choice for a track with the same recording', async () => {
  const { factory } = await start(
    'youtube',
    [
      { id: 'x', title: 'Deleted video', artist: '', entryId: 'se1', unavailable: true },
      track('x', 'Song', { entryId: 'se2' }),
    ],
    [],
    {
      destination: [
        track('d1', 'Song', { releaseDate: '1990' }),
        track('d2', 'Song', { releaseDate: '1995' }),
      ],
    },
    { mode: 'add' },
  )
  let plan = await engine.previewPair('pair', factory)
  assert.deepEqual(waiting(plan), ['se2>d1'])
  plan = await engine.resolveMatch(plan.id, 'x', 'd2', 0)
  assert.deepEqual(waiting(plan), ['se2>d2'])
  await sameAsNextCheck(plan, factory)
})

/** Apple Music is copied to, and holds an entry a person replaced: it waits to be removed by hand. */
const withOldEntry = (source: Track[], extra: Partial<Pair> = {}) =>
  start(
    'youtube',
    source,
    [track('o', 'Song', { entryId: 'de1' }), track('n', 'Song', { entryId: 'de2' })],
    {
      destination: [
        track('o', 'Song', { releaseDate: '1990' }),
        track('n', 'Song', { releaseDate: '1995' }),
      ],
    },
    { mode: 'add', ...extra },
    {
      links: { a: 'n' },
      replaced: [{ side: 'destination', entryId: 'de1', id: 'o', by: 'n', at: now() }],
    },
  )
const songs = [
  track('a', 'Song', { entryId: 'se1', album: 'Album' }),
  track('b', 'Song', { entryId: 'se2', album: 'Single' }),
]

test('a choice made while an entry waits to be removed by hand is settled as the next check reads it', async () => {
  const { factory } = await withOldEntry(songs)
  let plan = await engine.previewPair('pair', factory)
  // The old entry looks like the second track, and is nobody's counterpart.
  assert.deepEqual(
    [waiting(plan), listed(plan).removals, plan.unchanged],
    [['se2>o'], ['de1 replaced'], 1],
  )
  // The recording another track has: the two share its entry.
  plan = await engine.resolveMatch(plan.id, 'b', 'n', 0)
  assert.deepEqual(
    [waiting(plan), listed(plan).removals, plan.unchanged],
    [[], ['de1 replaced'], 2],
  )
  assert.deepEqual((await readMemory('pair')).shared, ['b'])
  await sameAsNextCheck(plan, factory)
})

test('the recording of an entry that waits to be removed by hand is added, not shared, when a person chooses it', async () => {
  const { to, factory } = await withOldEntry(songs)
  let plan = await engine.previewPair('pair', factory)
  plan = await engine.resolveMatch(plan.id, 'b', 'o', 0)
  assert.deepEqual([waiting(plan), plan.unchanged], [['se2>o'], 1])
  assert.equal((await readMemory('pair')).shared, undefined)
  const next = await sameAsNextCheck(plan, factory)
  await engine.applyPlan(next.id, factory)
  assert.deepEqual(to.writes, ['add o'])
})

test('a waiting track is not given an entry that waits to be removed by hand when another track is decided', async () => {
  const { factory } = await withOldEntry([...songs, track('z', 'Zed', { entryId: 'se3' })])
  let plan = await engine.previewPair('pair', factory)
  assert.deepEqual(waiting(plan), ['se2>o', 'se3>'])
  plan = await engine.skipMatch(plan.id, 'z', 1)
  assert.deepEqual(waiting(plan), ['se2>o'])
  // Nothing says the old entry is the waiting track's: it is still to add.
  assert.equal((await readMemory('pair')).links.b, undefined)
  await sameAsNextCheck(plan, factory)
})

for (const leading of ['youtube', 'apple'] as const)
  test(`a track left out sets its entry free: left over, and listed for removal where the sync mirrors (${leading} leads)`, async () => {
    const { factory } = await start(
      leading,
      [track('x', 'Song', { entryId: 'se1' }), track('x', 'Song', { entryId: 'se2' })],
      [track('dx', 'Song', { entryId: 'de1' })],
      { destination: [track('dx', 'Song')] },
    )
    let plan = await engine.previewPair('pair', factory)
    assert.deepEqual(listed(plan), {
      additions: [['se2', 'dx', 'clean', undefined]],
      removals: [],
      leftOver: [],
      unchanged: 1,
      held: undefined,
      blocked: undefined,
    })
    plan = await engine.skipMatch(plan.id, 'x', 0)
    const left = listed(plan)
    assert.deepEqual(
      [left.additions, left.removals, left.leftOver, left.unchanged],
      [[], ['de1'], ['de1'], 0],
    )
    // Apple Music is copied to where YouTube Music leads: the removal is the person's.
    if (leading === 'youtube') assert.match(plan.blocked || '', /Apple Music does not let apps/)
    else assert.equal(plan.blocked, undefined)
    await sameAsNextCheck(plan, factory)
  })

test('a track left out while removals are held back sets its entry free without listing it for removal', async () => {
  const { factory } = await start(
    'apple',
    [
      { id: 'dead', title: '', artist: '', entryId: 'se0', unavailable: true },
      track('x', 'Song', { entryId: 'se1' }),
      track('x', 'Song', { entryId: 'se2' }),
    ],
    [track('dx', 'Song', { entryId: 'de1' }), track('dj', 'Junk', { entryId: 'de2' })],
    { destination: [track('dx', 'Song')] },
  )
  let plan = await engine.previewPair('pair', factory)
  assert.deepEqual(
    [waiting(plan), listed(plan).removals, listed(plan).leftOver, plan.removalsHeld],
    [['se2>dx'], [], ['de2'], true],
  )
  plan = await engine.skipMatch(plan.id, 'x', 0)
  assert.deepEqual(
    [waiting(plan), listed(plan).removals, listed(plan).leftOver, plan.removalsHeld],
    [[], [], ['de1', 'de2'], true],
  )
  await sameAsNextCheck(plan, factory)
})

test('an entry listed for removal that a choice gives to a track is no longer left over, and nothing is left to remove by hand', async () => {
  // Apple Music is copied to. The entry reads under a title of its own.
  const { to, factory } = await start(
    'youtube',
    [track('a', 'Song', { entryId: 'se1' })],
    [track('t', 'Song (Official Video) 4K', { entryId: 'de1', artist: 'ArtistVEVO' })],
    {
      destination: [
        track('x', 'Song', { releaseDate: '1990' }),
        track('t', 'Song', { releaseDate: '1995' }),
      ],
    },
  )
  let plan = await engine.previewPair('pair', factory)
  assert.deepEqual(
    [waiting(plan), listed(plan).removals, listed(plan).leftOver],
    [['se1>x'], ['de1'], ['de1']],
  )
  assert.match(plan.blocked || '', /Apple Music does not let apps/)
  plan = await engine.resolveMatch(plan.id, 'a', 't', 0)
  assert.deepEqual(listed(plan), {
    additions: [],
    removals: [],
    leftOver: [],
    unchanged: 1,
    held: undefined,
    blocked: undefined,
  })
  assert.equal((await readMemory('pair')).links.a, 't')
  await sameAsNextCheck(plan, factory)
  assert.deepEqual(to.writes, [])
})

for (const rulesCheck of [true, false])
  test(`the copies a shared entry leaves to add have the verdict the next check gives them (rules check ${rulesCheck ? 'on' : 'off'})`, async () => {
    const { factory } = await start(
      'youtube',
      [
        track('e', 'Epsilon', { entryId: 'se1' }),
        track('e', 'Epsilon', { entryId: 'se2' }),
        track('b', 'Beta', { entryId: 'se3' }),
        track('b', 'Beta', { entryId: 'se4' }),
      ],
      // The one entry is a recording the library rules flag, which the person kept.
      [
        track('d1', 'Epsilon (Official Video) 4K', {
          entryId: 'de1',
          artist: 'ArtistVEVO',
          ...hits,
        }),
      ],
      {
        destination: [
          track('d1', 'Epsilon', { releaseDate: '1991', ...hits }),
          track('d2', 'Epsilon', { releaseDate: '1992' }),
        ],
      },
      { accepted: ['d1'], eraCheck: rulesCheck },
      { links: { e: 'd2', b: 'd1' }, shared: ['b'] },
    )
    let plan = await engine.previewPair('pair', factory)
    assert.deepEqual([waiting(plan), plan.unchanged], [['se1>d2', 'se2>d2', 'se4>d1'], 1])
    // The first track is to use the entry too: one copy of one track has it,
    // one copy of the other shares it, and the other two are to add.
    plan = await engine.resolveMatch(plan.id, 'e', 'd1', 1)
    assert.deepEqual(
      listed(plan).additions,
      ['se2', 'se4'].map((entry) =>
        rulesCheck ? [entry, 'd1', 'suspect', true] : [entry, 'd1', undefined, undefined],
      ),
    )
    await sameAsNextCheck(plan, factory)
  })

// --- Decisions without the saved reading -------------------------------------------

test('decisions made after the saved reading was lost are made on the list as it stands', async () => {
  const begin = async () => {
    await fs.rm(path.join(directory, 'bridge'), { recursive: true, force: true })
    const made = await start(
      'apple',
      [track('a', 'Song', { entryId: 'se1' }), track('a', 'Song', { entryId: 'se2' })],
      ['de1', 'de2'].map((entryId) =>
        track('t', 'Song (Official Video) 4K', { entryId, artist: 'ArtistVEVO' }),
      ),
      {
        destination: [
          track('x', 'Song', { releaseDate: '1990' }),
          track('t', 'Song', { releaseDate: '1995' }),
        ],
      },
    )
    const plan = await engine.previewPair('pair', made.factory)
    assert.deepEqual(listed(plan), {
      additions: [
        ['se1', 'x', 'clean', undefined],
        ['se2', 'x', 'clean', undefined],
      ],
      removals: ['de1', 'de2'],
      leftOver: ['de1', 'de2'],
      unchanged: 0,
      held: undefined,
      blocked: undefined,
    })
    // The memory is a cache, and it is gone.
    await removeMemory('pair')
    return { ...made, plan }
  }
  // Left out: no copy is listed any more.
  let { plan, factory } = await begin()
  plan = await engine.skipMatch(plan.id, 'a', 1)
  assert.deepEqual([waiting(plan), listed(plan).removals], [[], ['de1', 'de2']])
  assert.deepEqual((await readState()).pairs[0].skipped, ['a'])
  await sameAsNextCheck(plan, factory)
  // The recording both left-over entries hold: each copy uses one of them.
  ;({ plan, factory } = await begin())
  plan = await engine.resolveMatch(plan.id, 'a', 't', 1)
  assert.deepEqual(listed(plan), {
    additions: [],
    removals: [],
    leftOver: [],
    unchanged: 2,
    held: undefined,
    blocked: undefined,
  })
  assert.equal((await readMemory('pair')).links.a, 't')
  await sameAsNextCheck(plan, factory)
})

// --- Reading the playlists -----------------------------------------------------------

test('a linked recording is offered for a further copy only while a live entry of the playlist holds it', async () => {
  const copies = [track('b', 'Song', { entryId: 'se1' }), track('b', 'Song', { entryId: 'se2' })]
  const catalog = { destination: [track('m', 'Song')] }
  // The playlist does not hold the linked recording at all.
  let made = await start('apple', [copies[0]], [], catalog, {}, { links: { b: 'o' } })
  let plan = await engine.previewPair('pair', made.factory)
  assert.deepEqual([waiting(plan), ids(plan.additions[0].candidates)], [['se1>m'], ['m']])
  // It holds it as an entry the service withdrew.
  await fs.rm(path.join(directory, 'bridge'), { recursive: true, force: true })
  const withdrawn = track('o', 'Song', { entryId: 'de1' })
  made = await start(
    'apple',
    copies,
    [{ ...withdrawn, unavailable: true }],
    catalog,
    { accepted: ['entry:destination:de1'] },
    { links: { b: 'o' }, destination: [withdrawn] },
  )
  plan = await engine.previewPair('pair', made.factory)
  assert.deepEqual([waiting(plan), plan.unchanged], [['se2>m'], 1])
  // It holds it as an old entry that waits to be removed by hand.
  await fs.rm(path.join(directory, 'bridge'), { recursive: true, force: true })
  made = await start(
    'youtube',
    [copies[0]],
    [track('o', 'Song', { entryId: 'de1' }), track('n', 'Other name', { entryId: 'de2' })],
    catalog,
    { mode: 'add' },
    {
      links: { b: 'o' },
      replaced: [{ side: 'destination', entryId: 'de1', id: 'o', by: 'n', at: now() }],
    },
  )
  plan = await engine.previewPair('pair', made.factory)
  assert.deepEqual([waiting(plan), ids(plan.additions[0].candidates)], [['se1>m'], ['m']])
})

test('a single sharing track claims no entry before a track that looks like it', async () => {
  const from = new Service(false, [
    track('a', 'Alpha', { entryId: 'se1' }),
    track('c', 'Alpha', { entryId: 'se2', album: 'Single' }),
    track('l', 'Alpha (Live)', { entryId: 'se3' }),
  ])
  const to = new Service(
    false,
    [track('d', 'Alpha', { entryId: 'de1' }), track('d', 'Alpha', { entryId: 'de2' })],
    [track('d', 'Alpha')],
  )
  const { plan, memory } = await engine.analyse(pairOf('youtube'), from, to, {
    memory: { source: [], destination: [], links: { a: 'd', l: 'd' }, verdicts: {}, shared: ['l'] },
    rules: { ...DEFAULT_RULES, flag: { ...DEFAULT_RULES.flag, live: false } },
  })
  // The second entry goes to the track that looks like it; the sharing track shares.
  assert.deepEqual([waiting(plan), plan.removals, plan.unchanged], [[], [], 3])
  assert.deepEqual(
    engine
      .compare(memory)
      .rows.map((row) => `${row.state}:${row.source?.entryId}>${row.destination?.entryId}`),
    ['same:se1>de1', 'same:se2>de2', 'same:se3>de1'],
  )
})

test('of two syncs, only the one whose apply was interrupted reads as a failed apply', async () => {
  const plan = (pairId: string, state: Plan['state']): Plan => ({
    id: `plan-${pairId}`,
    pairId,
    createdAt: now(),
    sourceHash: '',
    destinationHash: '',
    additions: [],
    removals: [],
    unmatchedDestination: [],
    unchanged: 0,
    state,
  })
  await saveState({
    pairs: [pairOf('apple', { id: 'one' }), pairOf('apple', { id: 'two' })],
    plans: [plan('one', 'pending'), plan('two', 'applying')],
    events: [],
  })
  const state = await engine.readStateSettled()
  assert.deepEqual(
    state.plans.map((item) => [item.pairId, item.state, item.error]),
    [
      ['one', 'pending', undefined],
      ['two', 'failed', engine.APPLY_INTERRUPTED],
    ],
  )
  assert.deepEqual(
    (await readState()).plans.map((item) => item.state),
    ['pending', 'failed'],
  )
  assert.equal(state.events.length, 1)
})

test('a copy keeps nothing the leading copy lacks: no verdict where the lead has none', () => {
  const copy = (entryId: string, extra: object = {}) => ({
    source: track('s', 'Song', { entryId }),
    candidates: [],
    ...extra,
  })
  const plan = {
    additions: [
      copy('se1'),
      copy('se2', {
        target: track('d', 'Song'),
        verdict: { status: 'suspect' as const, by: 'rules' as const, issues: ['Compilation'] },
      }),
    ],
  }
  engine.sameForCopies(plan)
  assert.deepEqual(
    plan.additions.map((match) => ['target' in match, 'verdict' in match]),
    [
      [false, false],
      [false, false],
    ],
  )
})

test('an entry a left-out track sets free is remembered as the waiting track’s, so the comparison shows it at once', async () => {
  const { factory } = await start(
    'youtube',
    [
      track('a', 'Song', { entryId: 'se1' }),
      track('a', 'Song', { entryId: 'se2' }),
      track('b', 'Song', { entryId: 'se3', album: 'Single' }),
    ],
    // Only the recording itself says that this entry is the one.
    [track('t', 'Song (Official Video) 4K', { entryId: 'de1', artist: 'ArtistVEVO' })],
    {
      destination: [
        track('t', 'Song', { releaseDate: '1990' }),
        track('x', 'Song', { releaseDate: '1995' }),
      ],
    },
    {},
    { links: { a: 't' } },
  )
  let plan = await engine.previewPair('pair', factory)
  assert.deepEqual([waiting(plan), plan.unchanged], [['se2>t', 'se3>t'], 1])
  const shown = plan.id
  plan = await engine.skipMatch(plan.id, 'a')
  // The list changed, so what was shown before can no longer be decided on.
  assert.notEqual(plan.id, shown)
  await assert.rejects(engine.skipMatch(shown, 'b'), /out of date/)
  assert.deepEqual([waiting(plan), listed(plan).removals, plan.unchanged], [[], [], 1])
  const memory = await readMemory('pair')
  assert.equal(memory.links.b, 't')
  assert.deepEqual(
    engine
      .compare(memory, ['a'])
      .rows.map((row) => `${row.state}:${row.source?.entryId}>${row.destination?.entryId}`),
    ['missing:se1>undefined', 'missing:se2>undefined', 'same:se3>de1'],
  )
  await sameAsNextCheck(plan, factory)
})

// --- Round 14 --------------------------------------------------------------------

for (const leading of ['apple', 'youtube'] as const)
  for (const mode of ['add', 'mirror'] as const)
    for (const gone of ['removed from the playlist', 'left out'] as const)
      test(`a second copy of a track is added once the track it shared an entry with is ${gone} (${leading} leads, ${mode})`, async () => {
        const { from, to, factory } = await start(
          leading,
          [
            track('y', 'World', { entryId: 'se1' }),
            track('a', 'Song', { entryId: 'se2' }),
            track('a', 'Song', { entryId: 'se3' }),
          ],
          [track('dW', 'World', { entryId: 'de1' })],
          { destination: [track('dW', 'World')] },
          { auto: 'all', mode },
          { links: { y: 'dW', a: 'dW' }, shared: ['a'] },
        )
        // One copy shares the entry of the other track. The second is to add.
        let plan = await engine.previewPair('pair', factory)
        assert.deepEqual([waiting(plan), plan.unchanged], [['se3>dW'], 2])
        if (gone === 'left out') {
          const state = await readState()
          state.pairs[0].skipped = ['y']
          await saveState(state)
        } else from.records = from.records.slice(1)
        // The first copy has the entry as its own now: the second still waits.
        plan = await engine.previewPair('pair', factory)
        assert.deepEqual([waiting(plan), plan.removals, plan.unchanged], [['se3>dW'], [], 1])
        const rows = engine.compare(await readMemory('pair'), gone === 'left out' ? ['y'] : [])
        assert.deepEqual(
          rows.rows
            .filter((row) => row.source?.id === 'a')
            .map((row) => [row.source?.entryId, row.destination?.entryId]),
          [
            ['se2', 'de1'],
            ['se3', undefined],
          ],
        )
        for (let run = 0; run < 3; run++) {
          await engine.runScheduled('pair', factory)
          assert.deepEqual(to.writes, ['add dW'], `run ${run + 1}`)
        }
        assert.deepEqual(ids(to.records), ['dW', 'dW'])
      })

test('leaving out a track gives each of its entries to a track that waits for that recording', async () => {
  const { factory } = await start(
    'youtube',
    [
      track('a', 'Song', { entryId: 'se1' }),
      track('a', 'Song', { entryId: 'se2' }),
      track('a', 'Song', { entryId: 'se3' }),
      track('a', 'Song', { entryId: 'se6' }),
      track('b', 'Song', { entryId: 'se4', album: 'Single' }),
      track('c', 'Song', { entryId: 'se5', album: 'Second Single' }),
      track('d', 'Song', { entryId: 'se7', album: 'Third Single' }),
    ],
    ['de1', 'de2', 'de3'].map((entryId) =>
      track('t', 'Song (Official Video) 4K', { entryId, artist: 'ArtistVEVO' }),
    ),
    { destination: [track('t', 'Song', { releaseDate: '1990' })] },
    {},
    { links: { a: 't' } },
  )
  let plan = await engine.previewPair('pair', factory)
  assert.deepEqual([waiting(plan), plan.unchanged], [['se6>t', 'se4>t', 'se5>t', 'se7>t'], 3])
  plan = await engine.skipMatch(plan.id, 'a')
  assert.deepEqual([waiting(plan), listed(plan).removals, plan.unchanged], [[], [], 3])
  await sameAsNextCheck(plan, factory)
})

test('keeping a flagged recording leaves another flagged recording to decide, and Apply is refused until it is', async () => {
  const { to, factory } = await start(
    'youtube',
    [track('a', 'Song', { entryId: 'se1' }), track('b', 'Other', { entryId: 'se2' })],
    [],
    { destination: [track('d', 'Song', hits), track('e', 'Other', hits)] },
  )
  let plan = await engine.previewPair('pair', factory)
  plan = await engine.acceptMatch(plan.id, 'a', 0)
  assert.deepEqual(listed(plan).additions, [
    ['se1', 'd', 'suspect', true],
    ['se2', 'e', 'suspect', undefined],
  ])
  assert.deepEqual((await readState()).pairs[0].accepted, ['d'])
  await assert.rejects(engine.applyPlan(plan.id, factory), /flagged by your library rules/)
  assert.deepEqual(to.writes, [])
})

/** A withdrawn entry of the leading playlist is replaced with the song “Beta”. */
async function replaceWithBeta(factory: (provider: Provider) => Promise<Service>) {
  const plan = await engine.previewPair('pair', factory)
  const issue = plan.issues!.find((item) => item.kind === 'unavailable')!
  const found = await engine.findReplacements(plan.id, issue.id, factory, 'Beta')
  return engine.repairIssue(found.id, issue.id, 'sB', factory)
}

test('a copy that shares an entry hands the share on, also while another copy has an entry of its own', async () => {
  const { factory } = await start(
    'youtube',
    [
      track('y', 'World', { entryId: 'se1' }),
      track('sD', 'Delta', { entryId: 'se2' }),
      track('sD', 'Delta', { entryId: 'se3', unavailable: true }),
    ],
    [track('dW', 'World', { entryId: 'de1' }), track('dW', 'World', { entryId: 'de2' })],
    { source: [track('sB', 'Beta')], destination: [track('dB', 'Beta')] },
    { mode: 'add' },
    { links: { y: 'dW', sD: 'dW' }, shared: ['sD'] },
  )
  const result = await replaceWithBeta(factory)
  const memory = await readMemory('pair')
  assert.deepEqual([memory.links.sB, memory.links.sD, memory.shared], ['dW', 'dW', ['sB']])
  assert.deepEqual([waiting(result.plan!), result.plan!.unchanged], [[], 3])
})

test('nothing is concluded about copies while the recording of their link is not listed yet', async () => {
  // A person has just replaced the old recording with “dD” on the playlist
  // copied to, and the service's reading does not list it yet.
  const { factory } = await start(
    'youtube',
    [
      track('sD', 'Delta', { entryId: 'se1' }),
      track('sD', 'Delta', { entryId: 'se2', unavailable: true }),
    ],
    [track('dX', 'Delta', { entryId: 'de1' })],
    { source: [track('sB', 'Beta')], destination: [track('dB', 'Beta')] },
    { mode: 'add' },
    {
      links: { sD: 'dD' },
      replaced: [{ side: 'destination', entryId: 'de0', id: 'dOld', by: 'dD', at: now() }],
    },
  )
  const result = await replaceWithBeta(factory)
  assert.equal((await readMemory('pair')).links.sB, 'dD')
  assert.deepEqual(waiting(result.plan!), [])
})

test('the only copy of a track hands its entry on, although another track has none', async () => {
  const { factory } = await start(
    'youtube',
    [
      track('sD', 'Delta', { entryId: 'se1', unavailable: true }),
      track('sE', 'Echo', { entryId: 'se2' }),
    ],
    [track('dD', 'Delta', { entryId: 'de1' })],
    { source: [track('sB', 'Beta')], destination: [track('dB', 'Beta'), track('dE', 'Echo')] },
    { mode: 'add' },
    { links: { sD: 'dD' } },
  )
  const result = await replaceWithBeta(factory)
  assert.equal((await readMemory('pair')).links.sB, 'dD')
  assert.deepEqual(
    result.plan!.additions.map((match) => `${match.source.id}>${match.target?.id}`),
    ['sE>dE'],
  )
})

test('an apply that ends between the first reading and the lock is not marked as interrupted', async (t) => {
  await start('youtube', [], [])
  const state = await readState()
  const running: Plan = {
    id: 'plan',
    pairId: 'pair',
    createdAt: now(),
    sourceHash: '',
    destinationHash: '',
    additions: [],
    removals: [],
    unmatchedDestination: [],
    unchanged: 0,
    state: 'applying',
  }
  await saveState({ ...state, plans: [running] })
  const event = {
    id: 'e',
    pairId: 'pair',
    name: 'Mix',
    at: now(),
    message: 'Added 1 track, removed 0 tracks.',
    status: 'success' as const,
  }
  // The apply saves its result as the reader is about to take the lock.
  const mkdir = fs.mkdir.bind(fs)
  let ended = false
  t.mock.method(fs, 'mkdir', async (...args: Parameters<typeof fs.mkdir>) => {
    if (!ended && path.basename(String(args[0])).includes('lock')) {
      ended = true
      await saveState({ ...state, plans: [{ ...running, state: 'applied' }], events: [event] })
    }
    return mkdir(...args)
  })
  const seen = await engine.readStateSettled()
  assert.ok(ended, 'the lock was not taken')
  for (const result of [seen, await readState()])
    assert.deepEqual(
      [result.plans[0].state, result.plans[0].error, result.events.map((item) => item.message)],
      ['applied', undefined, [event.message]],
    )
})

for (const rulesCheck of [true, false])
  test(`a track that loses its entry to both copies of another is listed with the recording it had (rules check ${rulesCheck ? 'on' : 'off'})`, async () => {
    const { factory } = await start(
      'youtube',
      [
        track('c', 'Song', { entryId: 'se1' }),
        track('e', 'Other', { entryId: 'se2' }),
        track('e', 'Other', { entryId: 'se3' }),
      ],
      ['de1', 'de2'].map((entryId) => track('d1', 'Song', { entryId, ...hits })),
      { destination: [track('d1', 'Song', hits), track('d2', 'Other')] },
      { eraCheck: rulesCheck, accepted: ['d1'] },
    )
    let plan = await engine.previewPair('pair', factory)
    // The first track has one of the two entries, by its name alone.
    assert.deepEqual([waiting(plan), plan.unchanged], [['se2>d2', 'se3>d2'], 1])
    plan = await engine.searchMatch(plan.id, 'e', 1, 'Song', factory)
    plan = await engine.resolveMatch(plan.id, 'e', 'd1', 1)
    assert.deepEqual(
      [listed(plan).additions, plan.unchanged],
      [rulesCheck ? [['se1', 'd1', 'suspect', true]] : [['se1', 'd1', undefined, undefined]], 2],
    )
    await sameAsNextCheck(plan, factory)
  })

// --- Round 15 --------------------------------------------------------------------

for (const [mode, first] of [
  ['add', true],
  ['mirror', true],
  ['add', false],
  ['mirror', false],
] as const)
  test(`a share follows the track it is with, ${first ? "so a replacement of that track's entry holds for the sharing one too" : 'also when it is listed after'} (${mode})`, async () => {
    const { to, factory } = await start(
      'apple',
      [
        ...(first ? [track('sY', 'Why', { entryId: 'se1' })] : []),
        track('sA', 'Song', { entryId: 'se2' }),
        track('sA', 'Song', { entryId: 'se3' }),
        ...(first ? [] : [track('sY', 'Why', { entryId: 'se1' })]),
      ],
      [track('dW', 'Why', { entryId: 'de1' })],
      {
        destination: [track('dW', 'Why'), track('dX', 'Why', { album: 'X' }), track('dS', 'Song')],
      },
      { auto: 'all', mode },
    )
    // The person chooses, for the second track, the recording the first has.
    let plan = await engine.previewPair('pair', factory)
    plan = await engine.searchMatch(plan.id, 'sA', undefined, 'Why', factory)
    plan = await engine.resolveMatch(plan.id, 'sA', 'dW')
    await engine.applyPlan(plan.id, factory)
    assert.deepEqual(to.writes, ['add dW'])
    // Two copies of one track are never compared with one entry.
    await engine.previewPair('pair', factory)
    const { rows } = engine.compare(await readMemory('pair'))
    const entries = rows
      .filter((row) => row.source?.id === 'sA')
      .map((row) => row.destination?.entryId)
    assert.equal(entries.length, 2)
    assert.equal(new Set(entries).size, 2, entries.join(', '))
    if (!first) return
    // Both entries are withdrawn, and the person replaces the first.
    to.records = to.records.map((item) => ({ ...item, unavailable: true }))
    to.writes = []
    plan = await engine.previewPair('pair', factory)
    const issue = plan.issues!.find((item) => item.entryId === 'de1')!
    plan = await engine.findReplacements(plan.id, issue.id, factory, 'Why')
    await engine.repairIssue(plan.id, issue.id, 'dX', factory)
    const { links } = await readMemory('pair')
    assert.deepEqual([links.sY, links.sA], ['dX', 'dX'])
    // The recording the person replaced the first one from is not looked for again.
    for (let run = 0; run < 3; run++) await engine.runScheduled('pair', factory)
    assert.ok(!to.writes.some((write) => /^add (dS|dW)/.test(write)), to.writes.join(', '))
  })
