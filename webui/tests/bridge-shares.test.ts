import { after, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { Pair, Plan, Provider, Track } from '../lib/bridge/types.ts'
import type { MusicProvider } from '../lib/bridge/providers.ts'

// Round 10: shares that survive a replacement, searches that are kept, and
// what a service's late or failed answer may not cause.
const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'gamdl-shares-'))
process.env.CONFIG_DIR = directory
process.env.NODE_ENV = 'test'
const engine = await import('../lib/bridge/engine.ts')
const { normalize } = await import('../lib/bridge/matching.ts')
const { readMemory, readState, saveMemory, saveState } = await import('../lib/bridge/storage.ts')
after(() => fs.rm(directory, { recursive: true, force: true }))
beforeEach(() => fs.rm(path.join(directory, 'bridge'), { recursive: true, force: true }))

const track = (id: string, title: string, extra: Partial<Track> = {}): Track => ({
  id,
  title,
  artist: 'Artist',
  duration: 200,
  ...extra,
})
const hits = { album: 'Greatest Hits', compilation: true }
/** A service held in memory. As on Apple Music, one that cannot remove adds at the end. */
class Service implements MusicProvider {
  records: Track[]
  catalog: Track[]
  canRemove: boolean
  freeSearch: boolean
  searches: string[] = []
  writes: string[] = []
  /** The service refuses every add. */
  failAdd = false
  /** A reading the service keeps answering with, in place of the playlist as it is. */
  snapshot?: Track[]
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
    return (this.snapshot || this.records).map((item) => ({ ...item }))
  }
  async search(wanted: Track) {
    this.searches.push(wanted.id)
    return this.catalog
      .filter((item) => normalize(item.title) === normalize(wanted.title))
      .map((item) => ({ ...item }))
  }
  async searchText(words: string) {
    this.searches.push(`words:${words}`)
    return this.catalog
      .filter((item) => normalize(item.title).includes(normalize(words)))
      .map((item) => ({ ...item }))
  }
  async add(_id: string, target: Track, position?: number) {
    if (this.failAdd) throw new Error('The service refused the track.')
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
  /** What the person does in the service's own app. */
  removeByHand(entryId: string) {
    this.records = this.records.filter((item) => item.entryId !== entryId)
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
/** Replace the problem entry `entryId` with recording `targetId`, as the review page does. */
async function replace(
  factory: (provider: Provider) => Promise<Service>,
  entryId: string,
  targetId: string,
) {
  let plan = await savedPlan()
  const issue = plan.issues!.find((item) => item.entryId === entryId)
  assert.ok(issue, `no problem is listed for ${entryId}`)
  plan = await engine.findReplacements(plan.id, issue.id, factory)
  return engine.repairIssue(plan.id, issue.id, targetId, factory)
}

for (const leading of ['apple', 'youtube'] as const)
  for (const order of [['se1'], ['se2'], ['se1', 'se2'], ['se2', 'se1']])
    test(`a share survives replacements on the leading playlist (${leading} leads, ${order.join(' then ')})`, async () => {
      // Two recordings of one song on either side; both of the leading ones are flagged.
      const { from, to, factory } = await start(
        leading,
        [
          track('s1', 'Alpha', { entryId: 'se1', ...hits }),
          track('s2', 'Alpha', { entryId: 'se2', album: 'Best Of', compilation: true }),
          track('s3', 'Beta', { entryId: 'se3' }),
        ],
        [
          track('d1', 'Alpha', { entryId: 'de1', ...hits }),
          track('d2', 'Alpha', { entryId: 'de2', album: 'First' }),
          track('d3', 'Beta', { entryId: 'de3' }),
        ],
        {
          source: [
            track('sc', 'Alpha', { album: 'First' }),
            track('sx', 'Alpha', { album: 'Second' }),
          ],
          destination: [track('d2', 'Alpha', { album: 'First' })],
        },
        { auto: 'all' },
      )
      await engine.previewPair('pair', factory)
      // The flagged copy goes; both tracks now use the recording that stays.
      await replace(factory, 'de1', 'd2')
      if (!to.canRemove) to.removeByHand('de1')
      await engine.previewPair('pair', factory)
      assert.deepEqual((await readMemory('pair')).shared, ['s1'])
      // Then the sharing track, the track whose entry it is, or both are replaced.
      const replacement: Record<string, string> = { se1: 'sc', se2: 'sx' }
      for (const entryId of order) {
        await replace(factory, entryId, replacement[entryId])
        if (!from.canRemove) from.removeByHand(entryId)
        await engine.previewPair('pair', factory)
      }
      const written = to.writes.length
      for (let run = 0; run < 5; run++) await engine.runScheduled('pair', factory)
      assert.deepEqual(to.writes.slice(written), [], 'an automatic run wrote to the playlist')
      assert.deepEqual(
        to.writes.filter((write) => write.startsWith('add')),
        [],
      )
      assert.deepEqual(ids(to.records), ['d2', 'd3'])
      const plan = await savedPlan()
      assert.deepEqual([plan.additions, plan.removals, plan.unchanged], [[], [], 3])
      const memory = await readMemory('pair')
      const compared = engine.compare(memory)
      assert.deepEqual([compared.missing, compared.extra], [0, 0])
      // The share went to the recording that took the sharing track's place.
      if (order.includes('se1')) {
        assert.deepEqual(memory.shared, ['sc'])
        assert.equal(memory.links.sc, 'd2')
      } else assert.deepEqual(memory.shared, ['s1'])
    })

test('words typed for a dead entry nobody can name are kept across the next check', async () => {
  const { to, factory } = await start(
    'apple',
    [track('s1', 'Alpha', { entryId: 'se1' }), track('s2', 'Beta', { entryId: 'se2' })],
    [
      // Already withdrawn at the first check: neither title nor artist is known.
      { id: 'dead', title: 'Deleted video', artist: '', entryId: 'de0', unavailable: true },
      track('d1', 'Alpha', { entryId: 'de1', ...hits }),
      track('d2', 'Beta', { entryId: 'de2' }),
    ],
    { destination: [track('dc', 'Alpha', { album: 'First' }), track('g1', 'Gamma')] },
  )
  let plan = await engine.previewPair('pair', factory)
  const dead = () => plan.issues!.find((item) => item.entryId === 'de0')!
  assert.deepEqual([dead().was, dead().now], [undefined, undefined])
  plan = await engine.findReplacements(plan.id, dead().id, factory, 'Gamma')
  assert.deepEqual([ids(dead().candidates), dead().searched], [['g1'], true])
  assert.deepEqual(Object.keys((await readMemory('pair')).searches || {}), [
    'issue:destination:entry:de0',
  ])
  // Another entry is replaced, which is followed by a check.
  plan = (await replace(factory, 'de1', 'dc')).plan!
  assert.deepEqual([ids(dead().candidates), dead().searched], [['g1'], true])
  plan = await engine.previewPair('pair', factory)
  assert.deepEqual([ids(dead().candidates), dead().searched], [['g1'], true])
  assert.deepEqual(
    to.searches.filter((search) => search.startsWith('words:')),
    ['words:Gamma'],
  )
  // More words join what is listed.
  plan = await engine.findReplacements(plan.id, dead().id, factory, 'Alpha')
  assert.deepEqual(ids(dead().candidates), ['dc', 'g1'])
})

test('a withdrawn entry is not offered the recording that was withdrawn', async () => {
  const gone = track('d1', 'Alpha', { entryId: 'de1', album: 'First' })
  const { to, factory } = await start('apple', [track('s1', 'Alpha', { entryId: 'se1' })], [gone], {
    // The catalogue still lists the recording the playlist can no longer play.
    destination: [
      track('d1', 'Alpha', { album: 'First' }),
      track('d9', 'Alpha', { album: 'Again' }),
    ],
  })
  await engine.previewPair('pair', factory)
  to.records = [{ ...gone, unavailable: true }]
  let plan = await engine.previewPair('pair', factory)
  const issue = () => plan.issues!.find((item) => item.kind === 'unavailable')!
  assert.equal(issue().was?.id, 'd1')
  plan = await engine.findReplacements(plan.id, issue().id, factory)
  assert.deepEqual([ids(issue().candidates), issue().suggestedId], [['d9'], 'd9'])
  // Words bring it back from the service, and it is left out again.
  plan = await engine.findReplacements(plan.id, issue().id, factory, 'Alpha')
  assert.deepEqual(ids(issue().candidates), ['d9'])
  // Nor is it listed from a search an earlier version saved with it.
  for (const listed of [true, undefined] as const) {
    const memory = await readMemory('pair')
    memory.searches = {
      'issue:destination:d1': {
        at: new Date().toISOString(),
        candidates: to.catalog,
        ...(listed ? { listed } : {}),
      },
    }
    await saveMemory('pair', memory)
    plan = await engine.previewPair('pair', factory)
    assert.deepEqual(ids(issue().candidates), ['d9'], `listed: ${listed}`)
  }
})

test('a sharing track listed twice on the leading playlist is there once', async () => {
  const { to, factory } = await start(
    'apple',
    [
      track('s1', 'Alpha', { entryId: 'se1' }),
      track('s2', 'Alpha', { entryId: 'se2', album: 'First' }),
      track('s1', 'Alpha', { entryId: 'se3' }),
    ],
    [track('d2', 'Alpha', { entryId: 'de2', album: 'First' })],
    { destination: [track('d2', 'Alpha', { album: 'First' })] },
    { auto: 'all' },
  )
  // A person chose "use the one that is there" for s1.
  await saveMemory('pair', {
    source: [],
    destination: [],
    links: { s1: 'd2', s2: 'd2' },
    verdicts: {},
    shared: ['s1'],
  })
  const plan = await engine.previewPair('pair', factory)
  // The second copy needs an entry of its own, as a second copy of any track does.
  assert.equal(plan.unchanged, 2)
  assert.deepEqual(
    plan.additions.map((match) => [match.source.entryId, match.target?.id]),
    [['se3', 'd2']],
  )
  const memory = await readMemory('pair')
  const compared = engine.compare(memory)
  assert.deepEqual(
    compared.rows.map((row) => [row.source?.entryId, row.state]),
    [
      ['se1', 'same'],
      ['se2', 'same'],
      ['se3', 'missing'],
    ],
  )
  assert.deepEqual(memory.shared, ['s1'])
  // Applied, both copies have an entry, and nothing more is added.
  await engine.applyPlan(plan.id, factory)
  const after = await engine.previewPair('pair', factory)
  assert.deepEqual([after.additions, after.unchanged], [[], 3])
  for (let run = 0; run < 3; run++) await engine.runScheduled('pair', factory)
  assert.deepEqual(to.writes, ['add d2'])
  assert.deepEqual((await readMemory('pair')).shared, ['s1'])
})

test('where searching is free, a search the app made that found nothing is made again after a day', async () => {
  const age = async (days: number) => {
    const memory = await readMemory('pair')
    for (const entry of Object.values(memory.searches || {}))
      entry.at = new Date(Date.now() - days * 24 * 3600_000).toISOString()
    await saveMemory('pair', memory)
  }
  // Apple Music is copied to: a track to add, and a flagged entry, with nothing found for either.
  const apple = await start(
    'youtube',
    [track('s1', 'Nowhere', { entryId: 'se1' }), track('s2', 'Alpha', { entryId: 'se2' })],
    [track('d2', 'Alpha', { entryId: 'de2', ...hits })],
  )
  await engine.previewPair('pair', apple.factory)
  assert.deepEqual(apple.to.searches, ['s1', 'd2'])
  await age(0.5)
  await engine.previewPair('pair', apple.factory)
  assert.deepEqual(apple.to.searches, ['s1', 'd2'])
  await age(2)
  let plan = await engine.previewPair('pair', apple.factory)
  assert.deepEqual(apple.to.searches, ['s1', 'd2', 's1', 'd2'])
  // A search a person asked for is kept the week, also when it found nothing.
  const flagged = plan.issues!.find((item) => item.entryId === 'de2')!
  plan = await engine.findReplacements(plan.id, flagged.id, apple.factory)
  const asked = apple.to.searches.length
  await age(2)
  await engine.previewPair('pair', apple.factory)
  assert.deepEqual(apple.to.searches.slice(asked), ['s1'])
  // So is one that found something.
  apple.to.catalog = [track('n1', 'Nowhere')]
  await age(2)
  await engine.previewPair('pair', apple.factory)
  await age(2)
  await engine.previewPair('pair', apple.factory)
  assert.deepEqual(apple.to.searches.slice(asked), ['s1', 's1'])

  // YouTube Music is copied to: each search costs allowance, so the week stands.
  await fs.rm(path.join(directory, 'bridge'), { recursive: true, force: true })
  const youtube = await start('apple', [track('s1', 'Nowhere', { entryId: 'se1' })], [])
  await engine.previewPair('pair', youtube.factory)
  await age(2)
  await engine.previewPair('pair', youtube.factory)
  assert.deepEqual(youtube.to.searches, ['s1'])
  await age(8)
  await engine.previewPair('pair', youtube.factory)
  assert.deepEqual(youtube.to.searches, ['s1', 's1'])
})

test('a link beats a metadata lookalike in the check', async () => {
  for (const leading of ['apple', 'youtube'] as const) {
    await fs.rm(path.join(directory, 'bridge'), { recursive: true, force: true })
    // The lookalike stands first; the recording the track is linked to after it.
    const { factory } = await start(
      leading,
      [track('s1', 'Alpha', { entryId: 'se1' })],
      [
        track('look', 'Alpha', { entryId: 'de1', album: 'Another' }),
        track('d1', 'Alpha', { entryId: 'de2', album: 'First' }),
      ],
    )
    await saveMemory('pair', {
      source: [],
      destination: [],
      links: { s1: 'd1' },
      verdicts: {},
    })
    const plan = await engine.previewPair('pair', factory)
    assert.deepEqual([plan.additions, plan.unchanged], [[], 1])
    assert.deepEqual(
      plan.removals.map((item) => [item.id, item.position]),
      [['look', 0]],
      leading,
    )
    const rows = engine.compare(await readMemory('pair')).rows
    assert.deepEqual(
      rows.map((row) => [row.state, row.source?.id, row.destination?.id]),
      [
        ['same', 's1', 'd1'],
        ['extra', undefined, 'look'],
      ],
    )
  }
})

test('a replacement undone by hand on YouTube Music within ten minutes is left undone', async () => {
  const old = track('d1', 'Alpha', { entryId: 'de1', ...hits })
  const { to, factory } = await start(
    'apple',
    [track('s1', 'Alpha', { entryId: 'se1' }), track('s2', 'Beta', { entryId: 'se2' })],
    [old, track('d2', 'Beta', { entryId: 'de2' })],
    { destination: [track('dc', 'Alpha', { album: 'First' })] },
    { auto: 'all' },
  )
  await engine.previewPair('pair', factory)
  await replace(factory, 'de1', 'dc')
  assert.deepEqual(to.writes, ['add dc', 'remove de1'])
  // The person puts the old recording back and takes the new one out.
  to.records = [{ ...old, entryId: 'de9' }, to.records.find((item) => item.id === 'd2')!]
  for (let run = 0; run < 5; run++) await engine.runScheduled('pair', factory)
  assert.deepEqual(to.writes, ['add dc', 'remove de1'])
  assert.deepEqual(ids(to.records), ['d1', 'd2'])
  const plan = await savedPlan()
  assert.deepEqual([plan.additions, plan.removals, plan.unchanged], [[], [], 2])
  // The entry is a problem again, for the person to decide on.
  assert.deepEqual(
    plan.issues!.map((item) => [item.kind, item.entryId]),
    [['not-original', 'de9']],
  )
})

test('a replacement whose add fails writes nothing and is not remembered', async () => {
  for (const leading of ['apple', 'youtube'] as const) {
    await fs.rm(path.join(directory, 'bridge'), { recursive: true, force: true })
    const { to, factory } = await start(
      leading,
      [track('s1', 'Alpha', { entryId: 'se1' })],
      [track('d1', 'Alpha', { entryId: 'de1', ...hits })],
      { destination: [track('dc', 'Alpha', { album: 'First' })] },
    )
    let plan = await engine.previewPair('pair', factory)
    plan = await engine.findReplacements(plan.id, plan.issues![0].id, factory)
    // A later check lists the recording from the saved search.
    plan = await engine.previewPair('pair', factory)
    assert.deepEqual(ids(plan.issues![0].candidates), ['dc'])
    to.failAdd = true
    await assert.rejects(
      engine.repairIssue(plan.id, plan.issues![0].id, 'dc', factory),
      /^Error: Could not replace “Alpha”\. The service refused the track\.$/,
    )
    // The old entry was not removed, and no check takes it for replaced.
    assert.deepEqual([to.writes, ids(to.records)], [[], ['d1']])
    const memory = await readMemory('pair')
    assert.deepEqual([memory.replaced, memory.links, memory.shared], [undefined, {}, undefined])
    const state = await readState()
    assert.deepEqual(
      [state.events[0].status, state.events[0].message],
      ['error', 'Could not replace “Alpha”. The service refused the track.'],
    )
    // The entry can still be decided on, with the plan it was listed on.
    assert.equal(state.plans[0].state, 'pending')
    to.failAdd = false
    const again = await engine.previewPair('pair', factory)
    assert.deepEqual(
      [again.additions, again.removals, again.issues!.map((item) => item.entryId)],
      [[], [], ['de1']],
    )
  }
})

test('a reading from before a replacement, old entry included, causes no second write', async () => {
  const before = [
    track('d1', 'Alpha', { entryId: 'de1', ...hits }),
    track('d2', 'Beta', { entryId: 'de2' }),
  ]
  const { to, factory } = await start(
    'apple',
    [track('s1', 'Alpha', { entryId: 'se1' }), track('s2', 'Beta', { entryId: 'se2' })],
    before.map((item) => ({ ...item })),
    { destination: [track('dc', 'Alpha', { album: 'First' })] },
    { auto: 'all' },
  )
  await engine.previewPair('pair', factory)
  const plan = await savedPlan()
  const issue = (await engine.findReplacements(plan.id, plan.issues![0].id, factory)).issues![0]
  // YouTube Music made the replacement, and keeps answering with the playlist
  // as it was: the removed entry is listed, the added one is not.
  const add = to.add.bind(to)
  to.add = async (id, target, position) => {
    await add(id, target, position)
    to.snapshot = before
  }
  const result = await engine.repairIssue((await savedPlan()).id, issue.id, 'dc', factory)
  assert.deepEqual(to.writes, ['add dc', 'remove de1'])
  assert.deepEqual([result.plan?.additions, result.plan?.removals], [[], []])
  for (let run = 0; run < 3; run++) await engine.runScheduled('pair', factory)
  assert.deepEqual(to.writes, ['add dc', 'remove de1'])
  // The service catches up.
  to.snapshot = undefined
  for (let run = 0; run < 3; run++) await engine.runScheduled('pair', factory)
  assert.deepEqual(to.writes, ['add dc', 'remove de1'])
  assert.deepEqual(ids(to.records), ['dc', 'd2'])
  const last = await savedPlan()
  assert.deepEqual([last.additions, last.removals, last.issues, last.unchanged], [[], [], [], 2])
})

test('Activity says "ready" only of what can be applied now', async () => {
  const { factory } = await start('apple', [], [], {}, { auto: 'additions' })
  const chosen = {
    source: track('s1', 'Alpha'),
    target: track('d1', 'Alpha'),
    candidates: [track('d1', 'Alpha')],
    // Ready, but the decision model chose it: an automatic run leaves it to the person.
    pickedByModel: true,
  }
  const undecided = { source: track('s2', 'Beta'), candidates: [] }
  const lines: string[] = []
  for (const additions of [[chosen, undecided], [chosen]]) {
    const state = await readState()
    delete state.pairs[0].nothingApplied
    state.plans = [
      {
        id: 'plan',
        pairId: 'pair',
        createdAt: new Date().toISOString(),
        sourceHash: '',
        destinationHash: '',
        additions,
        removals: [],
        unmatchedDestination: [],
        unchanged: 0,
        state: 'pending',
      },
    ]
    await saveState(state)
    await engine.applyPlan('plan', factory, { auto: true })
    lines.push((await readState()).events[0].message)
  }
  assert.deepEqual(lines, [
    // Apply is unavailable while a track to add is undecided.
    'Nothing applied: 1 to decide, 1 waiting for you to apply.',
    'Nothing applied: 1 ready for you to apply.',
  ])
})
