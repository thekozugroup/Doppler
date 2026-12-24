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
const { ServiceError } = await import('../lib/bridge/providers.ts')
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
  /** The service refuses every removal. */
  failRemove = false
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
    if (this.failRemove) throw new Error('The service refused the removal.')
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

// --- Round 11 --------------------------------------------------------------------

for (const leading of ['apple', 'youtube'] as const)
  for (const copies of [2, 3])
    for (const replaced of Array.from({ length: copies }, (_, at) => `se${at + 2}`))
      test(`one copy of a sharing track shares, whichever copy is replaced (${leading} leads, ${copies} copies, ${replaced} replaced)`, async () => {
        const { from, to, factory } = await start(
          leading,
          [
            track('a', 'Alpha', { entryId: 'se1', album: 'First' }),
            // The same flagged recording, listed more than once.
            ...Array.from({ length: copies }, (_, at) =>
              track('l', 'Alpha', { entryId: `se${at + 2}`, ...hits }),
            ),
          ],
          [track('d', 'Alpha', { entryId: 'de1', album: 'First' })],
          {
            source: [track('l2', 'Alpha', { album: 'Second' })],
            destination: [track('d', 'Alpha', { album: 'First' })],
          },
        )
        // A person chose "use the one that is there" for the flagged recording.
        await saveMemory('pair', {
          source: [],
          destination: [],
          links: { a: 'd', l: 'd' },
          verdicts: {},
          shared: ['l'],
        })
        const waiting = (plan: Plan) => plan.additions.map((match) => match.source.entryId)
        const missing = async () =>
          engine
            .compare(await readMemory('pair'))
            .rows.filter((row) => row.state === 'missing')
            .map((row) => row.source?.entryId)
        // The first copy shares the entry; every further one is still to add.
        const others = Array.from({ length: copies - 1 }, (_, at) => `se${at + 3}`)
        let plan = await engine.previewPair('pair', factory)
        assert.deepEqual([waiting(plan), plan.unchanged], [others, 2])
        assert.deepEqual(await missing(), others)
        const result = await replace(factory, replaced, 'l2')
        if (!from.canRemove) from.removeByHand(replaced)
        plan = await engine.previewPair('pair', factory)
        const memory = await readMemory('pair')
        const added = from.records.find((item) => item.id === 'l2')!.entryId
        // As many tracks wait as before: the entry is shared by one track, not two.
        assert.equal(result.plan?.additions.length, copies - 1)
        assert.deepEqual([plan.additions.length, plan.unchanged], [copies - 1, 2])
        assert.deepEqual((await missing()).length, copies - 1)
        if (replaced === 'se2') {
          // The copy that shared hands the share on, and no other copy takes it.
          assert.deepEqual([memory.shared, memory.links.l2], [['l2'], 'd'])
          // The link went with it: a copy left behind must not take the entry from its owner.
          assert.equal(memory.links.l, undefined)
          assert.deepEqual(
            engine
              .compare(memory)
              .rows.filter((row) => row.state === 'same')
              .map((row) => row.source?.id),
            ['a', 'l2'],
          )
          assert.deepEqual(waiting(plan), others)
        } else {
          // A copy that was not there yet is replaced by a track that is not there yet.
          assert.deepEqual([memory.shared, memory.links.l2], [['l'], undefined])
          assert.deepEqual(
            [...waiting(plan)].sort(),
            [...others.filter((entryId) => entryId !== replaced), added].sort(),
          )
        }
        assert.deepEqual(ids(to.records), ['d'])
        assert.deepEqual(to.writes, [])
      })

test('a dead entry nobody can name is not offered its own recording, nor shown to the decision model', async () => {
  const { DEFAULT_RULES } = await import('../lib/bridge/rules.ts')
  const dead = { id: 'dead', title: 'Deleted video', artist: '', entryId: 'de0', unavailable: true }
  const { from, to, factory } = await start(
    'apple',
    [track('s1', 'Alpha', { entryId: 'se1' })],
    [dead, track('d1', 'Alpha', { entryId: 'de1' })],
    // The catalogue still lists the recording under its id.
    { destination: [track('dead', 'Gamma'), track('g1', 'Gamma')] },
  )
  let plan = await engine.previewPair('pair', factory)
  const issue = () => plan.issues!.find((item) => item.entryId === 'de0')!
  assert.deepEqual([issue().was, issue().now, issue().recordingId], [undefined, undefined, 'dead'])
  plan = await engine.findReplacements(plan.id, issue().id, factory, 'Gamma')
  assert.deepEqual(ids(issue().candidates), ['g1'])
  // The next check lists what was found, and still leaves the entry's own recording out.
  const memory = await readMemory('pair')
  memory.searches!['issue:destination:entry:de0'].candidates.unshift(track('dead', 'Gamma'))
  await saveMemory('pair', memory)
  plan = await engine.previewPair('pair', factory)
  assert.deepEqual(ids(issue().candidates), ['g1'])
  // With a decision model switched on, it is asked about tracks it can be
  // told the name of. This entry has candidates and no name.
  const asked: Array<Track | undefined> = []
  const checked = await engine.analyse(pairOf('apple'), from, to, {
    memory: await readMemory('pair'),
    rules: DEFAULT_RULES,
    ai: {
      enabled: true,
      preset: 'openrouter',
      baseUrl: 'https://llm.example/v1',
      model: 'm',
      apiKey: 'k',
    },
    verify: async (items) => {
      asked.push(...items.map((item) => item.track))
      return items.map(() => undefined)
    },
  })
  const listed = checked.plan.issues!.filter((item) => !item.was && !item.now)
  assert.deepEqual(
    listed.map((item) => ids(item.candidates)),
    [['g1']],
  )
  assert.ok(asked.length > 0, 'the model was not asked about anything')
  assert.deepEqual(
    asked.filter((item) => !item?.title || item.id === 'dead'),
    [],
  )
})

test('a dead entry nobody can name that comes back under another entry id is one problem, with nothing remembered for it', async () => {
  const dead = (entryId: string) => ({
    id: 'dead',
    title: 'Deleted video',
    artist: '',
    entryId,
    unavailable: true,
  })
  const { to, factory } = await start(
    'youtube',
    [track('s1', 'Alpha', { entryId: 'se1' })],
    [dead('de0'), track('d1', 'Alpha', { entryId: 'de1' })],
    { destination: [track('g1', 'Gamma')] },
    { mode: 'add', auto: 'all' },
  )
  let plan = await engine.previewPair('pair', factory)
  const problems = () => plan.issues!.map((item) => [item.entryId, ids(item.candidates)])
  plan = await engine.findReplacements(plan.id, plan.issues![0].id, factory, 'Gamma')
  assert.deepEqual(problems(), [['de0', ['g1']]])
  // The service lists the same dead entry under a new entry id.
  to.records[0] = dead('de9')
  plan = await engine.previewPair('pair', factory)
  assert.deepEqual(problems(), [['de9', []]])
  assert.deepEqual(plan.issues![0].searched, undefined)
  assert.deepEqual([plan.additions, plan.removals, plan.unchanged], [[], [], 1])
  // What was found for the old entry id is not kept for an entry that is gone.
  assert.deepEqual(Object.keys((await readMemory('pair')).searches || {}), [])
  // A kept entry is kept under its entry id, so this one is asked about again.
  plan = await engine.keepIssue(plan.id, plan.issues![0].id)
  assert.deepEqual(plan.issues, [])
  to.records[0] = dead('de10')
  plan = await engine.previewPair('pair', factory)
  assert.deepEqual(problems(), [['de10', []]])
  for (let run = 0; run < 3; run++) await engine.runScheduled('pair', factory)
  assert.deepEqual(to.writes, [])
})

test('a share is forgotten once its track is off the leading playlist and its entry is gone', async () => {
  const source = [
    track('a', 'Alpha', { entryId: 'se1', album: 'First' }),
    track('l', 'Alpha', { entryId: 'se2', album: 'Second' }),
  ]
  const { from, to, factory } = await start('youtube', source, [
    track('d', 'Alpha', { entryId: 'de1', album: 'First' }),
  ])
  const remember = (shared: string[], links: Record<string, string>) =>
    saveMemory('pair', { source: [], destination: [], links, verdicts: {}, shared })
  // Away from the leading playlist, the share lasts as long as the entry does.
  from.records = [source[0]]
  await remember(['l'], { a: 'd', l: 'd' })
  await engine.previewPair('pair', factory)
  assert.deepEqual((await readMemory('pair')).shared, ['l'])
  // The whole playlist read as empty says nothing about the one entry.
  to.records = []
  await engine.previewPair('pair', factory)
  assert.deepEqual((await readMemory('pair')).shared, ['l'])
  // The entry gone as well, nothing is left to share.
  to.records = [track('o', 'Other', { entryId: 'de9' })]
  await engine.previewPair('pair', factory)
  assert.equal((await readMemory('pair')).shared, undefined)
  // Nor is a share kept that is linked to nothing, or to a recording that is not there.
  to.records = [track('d', 'Alpha', { entryId: 'de1', album: 'First' })]
  for (const links of [{ a: 'd' }, { a: 'd', l: 'gone' }] as Array<Record<string, string>>) {
    await remember(['l'], links)
    await engine.previewPair('pair', factory)
    assert.equal((await readMemory('pair')).shared, undefined)
  }
})

test('a recording chosen for one copy of a track is chosen for every copy', async () => {
  const zeta = (id: string, extra: Partial<Track> = {}) =>
    track(id, 'Zeta', { isrc: `ISRC-${id.slice(1)}`, ...extra })
  const { to, factory } = await start(
    'youtube',
    [zeta('s1', { entryId: 'se1' }), zeta('s1', { entryId: 'se2' })],
    [],
    { destination: [zeta('d1', { releaseDate: '1991' }), zeta('d2', { releaseDate: '1992' })] },
    { mode: 'mirror', auto: 'all' },
  )
  let plan = await engine.previewPair('pair', factory)
  const targets = () => plan.additions.map((match) => match.target?.id)
  assert.deepEqual(targets(), ['d1', 'd1'])
  // The choice is kept for the recording, so both copies use it: applied as
  // it was, one copy's entry would be removed again by the next run.
  plan = await engine.resolveMatch(plan.id, 's1', 'd2', 1)
  assert.deepEqual(targets(), ['d2', 'd2'])
  await engine.applyPlan(plan.id, factory)
  for (let run = 0; run < 3; run++) await engine.runScheduled('pair', factory)
  assert.deepEqual(to.writes, ['add d2', 'add d2'])
  plan = await engine.previewPair('pair', factory)
  assert.deepEqual([plan.additions, plan.removals, plan.unchanged], [[], [], 2])
})

test('a track takes the entry it is linked to before a lookalike further up does', async () => {
  const { to, factory } = await start(
    'youtube',
    [
      track('s1', 'Gamma', { entryId: 'se1', album: 'First' }),
      track('s2', 'Gamma', { entryId: 'se2', album: 'Second' }),
    ],
    [track('d2', 'Gamma', { entryId: 'de1', album: 'Second' })],
    { destination: [track('d1', 'Gamma', { album: 'First' })] },
    { mode: 'add', auto: 'all' },
  )
  // s1 waits for a recording that is not in the playlist; s2 has its entry.
  await saveMemory('pair', {
    source: [],
    destination: [],
    links: { s1: 'd1', s2: 'd2' },
    verdicts: {},
  })
  const plan = await engine.previewPair('pair', factory)
  assert.deepEqual(
    plan.additions.map((match) => [match.source.entryId, match.target?.id]),
    [['se1', 'd1']],
  )
  assert.deepEqual(
    engine.compare(await readMemory('pair')).rows.map((row) => [row.source?.entryId, row.state]),
    [
      ['se1', 'missing'],
      ['se2', 'same'],
    ],
  )
  for (let run = 0; run < 3; run++) await engine.runScheduled('pair', factory)
  assert.deepEqual(to.writes, ['add d1'])
})

test('choosing the shared recording for a second copy of a sharing track leaves it to be added', async () => {
  const { to, factory } = await start(
    'youtube',
    [
      track('s2', 'Alpha', { entryId: 'se1', album: 'First' }),
      track('s1', 'Alpha', { entryId: 'se2' }),
      track('s1', 'Alpha', { entryId: 'se3' }),
    ],
    [track('d2', 'Alpha', { entryId: 'de1', album: 'First' })],
    { destination: [track('d2', 'Alpha', { album: 'First' })] },
  )
  await saveMemory('pair', {
    source: [],
    destination: [],
    links: { s1: 'd2', s2: 'd2' },
    verdicts: {},
    shared: ['s1'],
  })
  let plan = await engine.previewPair('pair', factory)
  assert.deepEqual([plan.additions.length, plan.unchanged], [1, 2])
  // The entry is shared by one copy already; the other is not there, whatever is chosen for it.
  plan = await engine.resolveMatch(plan.id, 's1', 'd2')
  assert.deepEqual(
    [plan.additions.map((match) => [match.source.entryId, match.target?.id]), plan.unchanged],
    [[['se3', 'd2']], 2],
  )
  const compared = engine.compare(await readMemory('pair'))
  assert.deepEqual([compared.missing, (await readMemory('pair')).shared], [1, ['s1']])
  await engine.applyPlan(plan.id, factory)
  plan = await engine.previewPair('pair', factory)
  assert.deepEqual([plan.additions, plan.unchanged, to.writes], [[], 3, ['add d2']])
})

test('a replacement whose removal fails says what was done, and nothing is added twice', async () => {
  // On the playlist copied from. The new recording takes over the counterpart.
  for (const there of [false, true]) {
    await fs.rm(path.join(directory, 'bridge'), { recursive: true, force: true })
    const first = track('sc', 'Alpha', { album: 'First', entryId: 'se2' })
    const { from, to, factory } = await start(
      'youtube',
      [track('s1', 'Alpha', { entryId: 'se1', ...hits }), ...(there ? [first] : [])],
      [track('d1', 'Alpha', { entryId: 'de1', album: 'First' })],
      { source: [track('sc', 'Alpha', { album: 'First' })] },
      { auto: 'additions' },
    )
    await saveMemory('pair', { ...(await readMemory('pair')), links: { s1: 'd1' } })
    const plan = await engine.previewPair('pair', factory)
    const before = plan.additions.length
    from.failRemove = true
    await assert.rejects(replace(factory, 'se1', 'sc'), (error: Error) => {
      assert.equal(
        error.message,
        `The new recording ${there ? 'is already in the playlist' : 'was added'}, but “Alpha” could not be removed. The service refused the removal. Remove the old track yourself in YouTube Music, then select Check now.`,
      )
      return true
    })
    assert.deepEqual(from.writes, there ? [] : ['add sc'])
    assert.equal(before, there ? 1 : 0)
    from.failRemove = false
    for (let run = 0; run < 3; run++) await engine.runScheduled('pair', factory)
    assert.deepEqual([to.writes, ids(to.records)], [[], ['d1']])
    assert.deepEqual((await savedPlan()).additions, [])
    // Also once the person has removed the old one.
    from.removeByHand('se1')
    await engine.runScheduled('pair', factory)
    assert.deepEqual([to.writes, (await savedPlan()).removals], [[], []])
  }
  // On the playlist copied to. The next check lists the old entry for removal.
  await fs.rm(path.join(directory, 'bridge'), { recursive: true, force: true })
  const { to, factory } = await start(
    'apple',
    [track('s1', 'Alpha', { entryId: 'se1' })],
    [track('d1', 'Alpha', { entryId: 'de1', ...hits })],
    { destination: [track('dc', 'Alpha', { album: 'First' })] },
  )
  await engine.previewPair('pair', factory)
  to.failRemove = true
  await assert.rejects(
    replace(factory, 'de1', 'dc'),
    /^Error: The new recording was added, but “Alpha” could not be removed\. .* Select Check now to see the remaining changes\.$/,
  )
  to.failRemove = false
  const plan = await engine.previewPair('pair', factory)
  assert.deepEqual([plan.additions, plan.removals.map((item) => item.entryId)], [[], ['de1']])
  await engine.applyPlan(plan.id, factory)
  assert.deepEqual(ids(to.records), ['dc'])
})

test('an old entry the service no longer has is not asked to be removed by hand', async () => {
  const { from, factory } = await start(
    'youtube',
    [track('s1', 'Alpha', { entryId: 'se1', ...hits })],
    [track('d1', 'Alpha', { entryId: 'de1', album: 'First' })],
    { source: [track('sc', 'Alpha', { album: 'First' })] },
  )
  await engine.previewPair('pair', factory)
  from.remove = async () => {
    throw new ServiceError('YouTube Music could not find that track.', 404)
  }
  await assert.rejects(
    replace(factory, 'se1', 'sc'),
    /could not be removed\. YouTube Music could not find that track\. Select Check now to see the remaining changes\.$/,
  )
})

test('the old track is to be removed by hand before the next check', async () => {
  const { from, factory } = await start(
    'youtube',
    [track('s1', 'Alpha', { entryId: 'se1', ...hits })],
    [track('d1', 'Alpha', { entryId: 'de1', album: 'First' })],
    { source: [track('sc', 'Alpha', { album: 'First' })] },
  )
  await engine.previewPair('pair', factory)
  from.remove = async () => {
    throw new ServiceError('The daily limit is reached. Select Check now after that.', 429)
  }
  await assert.rejects(
    replace(factory, 'se1', 'sc'),
    /could not be removed\. Remove the old track yourself in YouTube Music\. The daily limit is reached\. Select Check now after that\.$/,
  )
})

test('a removal that fails keeps a recording that two tracks now share', async () => {
  // The recording is there already, as the counterpart of the second track.
  const { to, factory } = await start(
    'apple',
    [
      track('s1', 'Alpha', { entryId: 'se1', album: 'First' }),
      track('s2', 'Alpha', { entryId: 'se2', album: 'Second' }),
    ],
    [
      track('d1', 'Alpha', { entryId: 'de1', ...hits }),
      track('dc', 'Alpha', { entryId: 'de2', album: 'First' }),
    ],
    { destination: [track('dc', 'Alpha', { album: 'First' })] },
  )
  await saveMemory('pair', { ...(await readMemory('pair')), links: { s1: 'd1', s2: 'dc' } })
  await engine.previewPair('pair', factory)
  to.remove = async () => {
    throw new Error('It is broken. Select Check now again later.')
  }
  await assert.rejects(
    replace(factory, 'de1', 'dc'),
    /^Error: The new recording is already in the playlist, but “Alpha” could not be removed\. It is broken\. Select Check now again later\.$/,
  )
  const plan = await engine.previewPair('pair', factory)
  assert.deepEqual([plan.additions, plan.removals.map((item) => item.entryId)], [[], ['de1']])
})

for (const leading of ['apple', 'youtube'] as const)
  test(`a replacement that a waiting track asks for is not added again before it is listed (${leading} leads)`, async () => {
    const live = track('dx', 'Alpha (Live)', { entryId: 'de1', album: 'Live at Home' })
    const { to, factory } = await start(
      leading,
      [
        track('s1', 'Alpha', { entryId: 'se1', album: 'First' }),
        track('s2', 'Alpha', { entryId: 'se2', album: 'First' }),
      ],
      [live],
      { destination: [track('dc', 'Alpha', { album: 'First' })] },
      { auto: 'additions' },
    )
    // Not an automatic check: both tracks still wait to be added.
    const plan = await engine.previewPair('pair', factory)
    assert.deepEqual(
      plan.additions.map((match) => match.target?.id),
      ['dc', 'dc'],
    )
    const issue = plan.issues!.find((item) => item.entryId === 'de1')!
    const listed = (await engine.searchMatch(plan.id, 's1', 0, 'Alpha', factory)).id
    await engine.findReplacements(listed, issue.id, factory, 'Alpha')
    // The service goes on answering with the playlist as it was.
    to.snapshot = to.records.map((item) => ({ ...item }))
    const saved = await savedPlan()
    const { plan: after } = await engine.repairIssue(saved.id, issue.id, 'dc', factory)
    // One track has the recording; the other still needs a copy of its own.
    assert.equal(after?.unchanged, 1)
    assert.equal(after?.additions.length, 1)
    to.snapshot = undefined
    for (let run = 0; run < 3; run++) await engine.runScheduled('pair', factory)
    assert.equal(to.records.filter((item) => item.id === 'dc').length, 2)
  })

/** A reading that does not list what a replacement adds, until `caughtUp` is called. */
const lagging = (service: Service) => {
  service.snapshot = service.records.map((item) => ({ ...item }))
  return () => {
    service.snapshot = undefined
  }
}
const liveAlpha = track('dx', 'Alpha (Live)', { entryId: 'de1', album: 'Live at Home' })
const alpha = { album: 'First', releaseDate: '1985' }
const releases = [
  track('dc', 'Alpha', alpha),
  track('dd', 'Alpha', { album: 'Second', releaseDate: '1995' }),
]
/** Replace the live entry with `targetId`, found with typed words. */
async function replaceLive(
  factory: Parameters<typeof replace>[0],
  targetId: string,
  entryId = 'de1',
) {
  const plan = await savedPlan()
  const issue = plan.issues!.find((item) => item.entryId === entryId)!
  const found = await engine.findReplacements(plan.id, issue.id, factory, 'Alpha')
  return engine.repairIssue(found.id, issue.id, targetId, factory)
}

for (const known of [true, false])
  for (const mode of ['add', 'mirror'] as const)
    test(`a waiting track takes a late replacement that is another release (${mode}, ${known ? 'among' : 'not among'} its results)`, async () => {
      const { to, factory } = await start(
        'apple',
        [track('s1', 'Alpha', { entryId: 'se1', ...alpha })],
        [liveAlpha],
        { destination: known ? releases : releases.slice(0, 1) },
        { mode, auto: 'all' },
      )
      const plan = await engine.previewPair('pair', factory)
      assert.equal(plan.additions[0].target?.id, 'dc')
      to.catalog = releases
      const caughtUp = lagging(to)
      await replaceLive(factory, 'dd')
      await engine.runScheduled('pair', factory)
      caughtUp()
      for (let run = 0; run < 2; run++) await engine.runScheduled('pair', factory)
      assert.deepEqual(ids(to.records), ['dd'])
    })

test('a late replacement does not undo the recording a person chose', async () => {
  for (const late of [false, true]) {
    await fs.rm(path.join(directory, 'bridge'), { recursive: true, force: true })
    const { to, factory } = await start(
      'apple',
      [
        track('s1', 'Alpha', { entryId: 'se1', ...alpha }),
        track('s1', 'Alpha', { entryId: 'se2', ...alpha }),
      ],
      [liveAlpha],
      { destination: releases },
      { auto: 'additions' },
    )
    const plan = await engine.previewPair('pair', factory)
    await engine.resolveMatch(plan.id, 's1', 'dc')
    const caughtUp = late ? lagging(to) : () => {}
    await replaceLive(factory, 'dd')
    // One copy takes the replacement; the other keeps what was chosen for it,
    // also when the choice is made again meanwhile.
    await engine.resolveMatch((await savedPlan()).id, 's1', 'dc')
    assert.deepEqual(
      (await savedPlan()).additions.map((match) => match.target?.id),
      ['dc'],
    )
    caughtUp()
    await engine.runScheduled('pair', factory)
    assert.deepEqual(ids(to.records).sort(), ['dc', 'dd'])
    assert.equal((await readMemory('pair')).links.s1, 'dc')
  }
})

for (const leading of ['apple', 'youtube'] as const)
  test(`a share lasts while its replacement is not listed yet (${leading} leads)`, async () => {
    const { to, factory } = await start(
      leading,
      [
        track('s1', 'Alpha', { entryId: 'se1', ...alpha }),
        track('s2', 'Alpha (Live)', { entryId: 'se2', album: 'Live at Home' }),
      ],
      [liveAlpha],
      { destination: releases },
      { auto: 'additions' },
    )
    const memory = await readMemory('pair')
    await saveMemory('pair', { ...memory, links: { s1: 'dx' }, shared: ['s1'] })
    const plan = await engine.previewPair('pair', factory)
    assert.deepEqual(plan.additions, [])
    const caughtUp = lagging(to)
    await replaceLive(factory, 'dc')
    assert.deepEqual((await readMemory('pair')).shared, ['s1', 's2'])
    caughtUp()
    for (let run = 0; run < 2; run++) await engine.runScheduled('pair', factory)
    assert.equal(to.records.filter((item) => item.id === 'dc').length, 1)
  })

test('a late replacement stands only for the track it belongs to', async () => {
  // The old entry was the counterpart of the live track, and the new one is.
  const first = await start(
    'apple',
    [
      track('s1', 'Alpha (Live)', { entryId: 'se1', album: 'Live at Home' }),
      track('s2', 'Alpha', { entryId: 'se2', ...alpha }),
    ],
    [liveAlpha],
    { destination: releases },
  )
  await engine.previewPair('pair', first.factory)
  lagging(first.to)
  await replaceLive(first.factory, 'dd')
  assert.deepEqual(
    (await savedPlan()).additions.map((match) => [match.source.id, match.target?.id]),
    [['s2', 'dc']],
  )
  // On the playlist copied from: what is new there is on no other playlist yet.
  await fs.rm(path.join(directory, 'bridge'), { recursive: true, force: true })
  const second = await start(
    'youtube',
    [
      { ...liveAlpha, id: 'sx', entryId: 'se1' },
      track('s2', 'Alpha', { entryId: 'se2', ...alpha }),
    ],
    [],
    { source: [track('sd', 'Alpha', { album: 'Second' })], destination: releases },
  )
  await engine.previewPair('pair', second.factory)
  lagging(second.from)
  await replaceLive(second.factory, 'sd', 'se1')
  assert.ok((await savedPlan()).additions.some((match) => match.source.id === 's2'))
})

test('a late replacement goes to the track that waits, not only to those that share it', async () => {
  const { to, factory } = await start(
    'youtube',
    [
      track('s1', 'Alpha', { entryId: 'se1', ...alpha }),
      track('s2', 'Alpha', { entryId: 'se2', album: 'Second' }),
      track('s3', 'Alpha (Live)', { entryId: 'se3', album: 'Live at Home' }),
    ],
    [liveAlpha],
    { destination: releases },
    { auto: 'additions' },
  )
  await saveMemory('pair', {
    ...(await readMemory('pair')),
    links: { s2: 'dx', s3: 'dx' },
    shared: ['s2'],
  })
  const plan = await engine.previewPair('pair', factory)
  assert.deepEqual(
    plan.additions.map((match) => match.source.id),
    ['s1'],
  )
  const caughtUp = lagging(to)
  await replaceLive(factory, 'dc')
  await engine.runScheduled('pair', factory)
  caughtUp()
  for (let run = 0; run < 2; run++) await engine.runScheduled('pair', factory)
  assert.equal(to.records.filter((item) => item.id === 'dc').length, 1)
})

for (const listed of ['neither change', 'only the addition'])
  test(`an old entry that is removed but still listed stands for no track (${listed})`, async () => {
    const live = { album: 'Live at Home' }
    const { to, factory } = await start(
      'apple',
      [
        track('s1', 'Alpha', { entryId: 'se1', ...alpha }),
        track('s2', 'Alpha (Live)', { entryId: 'se2', ...live }),
        track('s3', 'Beta', { entryId: 'se3' }),
      ],
      [liveAlpha, { ...liveAlpha, entryId: 'de2' }, track('db', 'Beta', { entryId: 'de3' })],
      { destination: releases },
      { mode: 'mirror', auto: 'all' },
    )
    // A person chose the live recording for the studio track.
    await saveMemory('pair', { ...(await readMemory('pair')), links: { s1: 'dx' } })
    assert.deepEqual((await engine.previewPair('pair', factory)).additions, [])
    const caughtUp = lagging(to)
    await replaceLive(factory, 'dc')
    const added = to.records.find((item) => item.id === 'dc')!
    if (listed === 'only the addition') {
      to.snapshot = [...to.snapshot!, { ...added }]
      await engine.previewPair('pair', factory)
    }
    const { removals, additions, unmatchedDestination } = await savedPlan()
    assert.deepEqual([removals, additions, unmatchedDestination], [[], [], []])
    await engine.runScheduled('pair', factory)
    caughtUp()
    for (let run = 0; run < 2; run++) await engine.runScheduled('pair', factory)
    assert.deepEqual(ids(to.records).sort(), ['db', 'dc', 'dx'])
  })

test('a late replacement does not stand for a track with another name', async () => {
  const { to, factory } = await start(
    'apple',
    [track('s1', 'Beta', { entryId: 'se1' })],
    [liveAlpha],
    { destination: [...releases, track('db', 'Beta')] },
  )
  await engine.previewPair('pair', factory)
  lagging(to)
  await replaceLive(factory, 'dc')
  assert.deepEqual(
    (await savedPlan()).additions.map((match) => match.target?.id),
    ['db'],
  )
})

test('the recording of a saved replacement is kept only when it can be read', async () => {
  const record = { side: 'destination', entryId: 'd1', id: 'a', by: 'dc' }
  const recording = track('dc', 'Alpha')
  for (const saved of [recording, null, 'dc', { id: 'dc' }, { ...recording, title: 5 }]) {
    await saveMemory('pair', {
      ...(await readMemory('pair')),
      replaced: [{ ...record, recording: saved }],
    } as never)
    assert.deepEqual((await readMemory('pair')).replaced, [
      saved === recording ? { ...record, recording } : record,
    ])
  }
})

/**
 * Readings of `service` that are late in one of two ways: `nothing` new is
 * listed, or what was added is and what was removed is still there too.
 */
const lateReadings = (service: Service, kind: 'nothing' | 'additions') => {
  const before = service.records.map((item) => ({ ...item }))
  const read = service.tracks.bind(service)
  service.tracks = async () => {
    const now = await read()
    const added = now.filter((item) => !before.some((old) => old.entryId === item.entryId))
    return kind === 'nothing' ? before.map((item) => ({ ...item })) : [...before, ...added]
  }
  return () => {
    service.tracks = read
  }
}
const songs = ['Alpha', 'Beta', 'Gamma', 'Delta']
/** Four songs on both playlists. The first two are live on the `side` playlist, and are to be replaced. */
async function fourSongs(side: 'source' | 'destination', leading: Provider) {
  const list = (prefix: string, live: boolean) =>
    songs.map((title, at) =>
      track(`${prefix}${at}`, live && at < 2 ? `${title} (Live)` : title, {
        entryId: `${prefix}e${at}`,
        album: title,
      }),
    )
  const right = (prefix: string) =>
    songs.map((title, at) => track(`${prefix}n${at}`, title, { album: title }))
  const begun = await start(
    leading,
    list('s', side === 'source'),
    list('d', side === 'destination'),
    { source: right('s'), destination: right('d') },
    { mode: 'mirror', auto: 'all' },
  )
  await saveMemory('pair', { ...(await readMemory('pair')), links: { s0: 'd0', s1: 'd1' } })
  await engine.previewPair('pair', begun.factory)
  const replaceSong = async (at: number) => {
    const prefix = side === 'source' ? 's' : 'd'
    const plan = await savedPlan()
    const issue = plan.issues!.find((item) => item.entryId === `${prefix}e${at}`)!
    const found = await engine.findReplacements(plan.id, issue.id, begun.factory, songs[at])
    return engine.repairIssue(found.id, issue.id, `${prefix}n${at}`, begun.factory)
  }
  return { ...begun, replaceSong }
}

for (const side of ['source', 'destination'] as const)
  for (const kind of ['nothing', 'additions'] as const)
    test(`tracks replaced one after the other during late readings keep their counterparts (${side}, ${kind})`, async () => {
      // YouTube Music is the service that can remove, and so lists what is gone.
      const { from, to, factory, replaceSong } = await fourSongs(
        side,
        side === 'source' ? 'youtube' : 'apple',
      )
      const service = side === 'source' ? from : to
      const caughtUp = lateReadings(service, kind)
      await replaceSong(0)
      await replaceSong(1)
      const { links } = await readMemory('pair')
      for (const at of [0, 1])
        assert.equal(
          links[side === 'source' ? `sn${at}` : `s${at}`],
          side === 'source' ? `d${at}` : `dn${at}`,
        )
      const plan = await savedPlan()
      assert.deepEqual([plan.additions, plan.removals, plan.unmatchedDestination], [[], [], []])
      // What is removed already is not shown either.
      const shown = engine.compare(await readMemory('pair')).rows
      assert.ok(
        !shown.some((row) => /\(Live\)/.test(`${row.source?.title}${row.destination?.title}`)),
      )
      await engine.runScheduled('pair', factory)
      caughtUp()
      for (let run = 0; run < 2; run++) await engine.runScheduled('pair', factory)
      for (const list of [from.records, to.records])
        assert.deepEqual(list.map((item) => item.title).sort(), [...songs].sort())
    })

test('a recording that is only still listed is added when it is chosen for another track', async () => {
  const { to, factory } = await start(
    'apple',
    [track('s1', 'Alpha', { entryId: 'se1', ...alpha }), track('s2', 'Alpha', { entryId: 'se2' })],
    [liveAlpha, track('dy', 'Alpha (Live)', { entryId: 'de2', album: 'Tour' })],
    { destination: [...releases, liveAlpha] },
    { auto: 'additions' },
  )
  await engine.previewPair('pair', factory)
  lagging(to)
  await replaceLive(factory, 'dc')
  await replaceLive(factory, 'dx', 'de2')
  assert.deepEqual(ids(to.records).sort(), ['dc', 'dx'])
})

test('the counterpart of a late replacement on the leading playlist is not removed', async () => {
  const { from, to, factory } = await start(
    'youtube',
    [{ ...liveAlpha, id: 'sx', entryId: 'se1' }, track('s2', 'Beta', { entryId: 'se2' })],
    [track('dd', 'Alpha', { entryId: 'de1' }), track('db', 'Beta', { entryId: 'de2' })],
    { source: [track('sc', 'Alpha', alpha)] },
    { mode: 'mirror' },
  )
  assert.deepEqual(ids((await engine.previewPair('pair', factory)).removals), ['dd'])
  lagging(from)
  await replaceLive(factory, 'sc', 'se1')
  assert.deepEqual((await savedPlan()).removals, [])
  assert.deepEqual(ids(to.records), ['dd', 'db'])
})

test('a late track on the leading playlist follows its counterpart when that is replaced', async () => {
  const { from, factory, replaceSong } = await fourSongs('source', 'youtube')
  const { to } = { to: await factory('apple') }
  const caughtUp = lateReadings(from, 'nothing')
  await replaceSong(0)
  // Its counterpart now turns out to be another version, and is replaced too.
  const service = to as Service
  service.records[0].title = 'Alpha (Live)'
  await engine.previewPair('pair', factory)
  const plan = await savedPlan()
  const issue = plan.issues!.find((item) => item.entryId === 'de0')!
  const found = await engine.findReplacements(plan.id, issue.id, factory, 'Alpha')
  await engine.repairIssue(found.id, issue.id, 'dn0', factory)
  assert.equal((await readMemory('pair')).links.sn0, 'dn0')
  caughtUp()
  const after = await engine.previewPair('pair', factory)
  assert.deepEqual(after.additions, [])
})

test('an entry counts as removed only on its playlist, by its own id, and for 10 minutes', () => {
  const old = track('dx', 'Beta', { entryId: 'e1' })
  const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()
  const shown = (record: object, minutes = 0, read = 0) => {
    const at = ago(minutes)
    const { rows } = engine.compare({
      checkedAt: ago(read),
      source: [track('s1', 'Alpha', { entryId: 'e1' })],
      destination: [old, track('dc', 'Alpha', { entryId: 'e2' })],
      links: {},
      verdicts: {},
      replaced: [{ side: 'destination', id: 'dx', by: 'dc', removed: true, at, ...record }],
    })
    return rows.map((row) => [row.source?.id, row.destination?.id])
  }
  const counterpart = ['s1', 'dc']
  const extra = [undefined, 'dx']
  assert.deepEqual(shown({ entryId: 'e1' }), [counterpart])
  assert.deepEqual(shown({ entryId: 'e1' }, 11), [counterpart, extra])
  // The minutes count up to the reading that lists it, not up to now.
  assert.deepEqual(shown({ entryId: 'e1' }, 60, 55), [counterpart])
  // The replacement can be later than the reading, but not still to come.
  assert.deepEqual(shown({ entryId: 'e1' }, 5, 60), [counterpart])
  assert.deepEqual(shown({ entryId: 'e1' }, -5), [counterpart, extra])
  assert.deepEqual(shown({}), [counterpart, extra])
})

test('a late track keeps its recording while another entry holds it', async () => {
  const { factory } = await start(
    'youtube',
    [track('s1', 'Alpha (Live)', { entryId: 'se1' })],
    [liveAlpha, { ...liveAlpha, entryId: 'de2' }],
    { destination: releases },
  )
  const late = { side: 'source', entryId: 'se9', id: 'sx', by: 'sn', removed: true }
  await saveMemory('pair', {
    ...(await readMemory('pair')),
    links: { sn: 'dx' },
    replaced: [{ ...late, at: new Date().toISOString() }],
  } as never)
  await engine.previewPair('pair', factory)
  await replaceLive(factory, 'dc')
  assert.equal((await readMemory('pair')).links.sn, 'dx')
  // The first entry still waits to be removed by hand, and holds nothing for it.
  await replaceLive(factory, 'dd', 'de2')
  assert.equal((await readMemory('pair')).links.sn, 'dd')
})

test('a late reading still counts as late when a person comes back to it', async (t) => {
  const { from, to, factory, replaceSong } = await fourSongs('source', 'youtube')
  const caughtUp = lateReadings(from, 'additions')
  await replaceSong(0)
  assert.equal((await readState()).pairs[0].trackCount, 4)
  const rows = async () =>
    engine
      .compare(await readMemory('pair'))
      .rows.map((row) => [row.source?.id, row.destination?.id])
      .sort()
  const expected = [
    ['s1', 'd1'],
    ['s2', 'd2'],
    ['s3', 'd3'],
    ['sn0', 'd0'],
  ]
  assert.deepEqual(await rows(), expected)
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 11 * 60_000 })
  assert.deepEqual(await rows(), expected)
  // Its counterpart is replaced by a recording with another title.
  const plan = await savedPlan()
  const song = track('d0', 'Alpha', { entryId: 'de0' })
  const issue = { side: 'destination', kind: 'not-original', position: 0, entryId: 'de0' } as const
  await saveState({
    ...(await readState()),
    plans: [{ ...plan, issues: [{ ...issue, id: 'i', now: song, candidates: [] }] }],
  })
  to.catalog = [track('dp', 'Alpha, Pt. 1')]
  await engine.findReplacements(plan.id, 'i', factory, 'Alpha, Pt. 1')
  await engine.repairIssue((await savedPlan()).id, 'i', 'dp', factory)
  assert.equal((await readMemory('pair')).links.sn0, 'dp')
  caughtUp()
  for (let run = 0; run < 2; run++) await engine.runScheduled('pair', factory)
  assert.ok(to.records.some((item) => item.id === 'dp'))
  assert.equal(to.records.filter((item) => item.title.startsWith('Alpha')).length, 2)
})

test('an old entry that waits to be removed is not taken for the counterpart of a late track', async () => {
  const { from, factory } = await start(
    'youtube',
    [{ ...liveAlpha, id: 'sx', entryId: 'se1' }],
    [track('dh', 'Alpha', { entryId: 'de1', album: 'Greatest Hits' })],
    { source: [track('sc', 'Alpha', alpha)], destination: releases },
    { mode: 'mirror' },
  )
  await engine.previewPair('pair', factory)
  await replaceLive(factory, 'dc', 'de1')
  lagging(from)
  await replaceLive(factory, 'sc', 'se1')
  assert.deepEqual(ids((await savedPlan()).removals), ['dh'])
})

test('a track that is listed already does not share when its counterpart is replaced', async () => {
  const { factory } = await start(
    'apple',
    [{ ...liveAlpha, id: 'sx', entryId: 'se1' }],
    [track('dh', 'Alpha', { entryId: 'de1', album: 'Greatest Hits' })],
    { source: [track('sc', 'Alpha', alpha)], destination: releases },
    { mode: 'mirror' },
  )
  await saveMemory('pair', { ...(await readMemory('pair')), links: { sx: 'dh' } })
  await engine.previewPair('pair', factory)
  await replaceLive(factory, 'sc', 'se1')
  await replaceLive(factory, 'dc', 'de1')
  const { shared, links } = await readMemory('pair')
  assert.deepEqual([shared, links.sc], [undefined, 'dc'])
})

test('a late track keeps an entry of its own beside one another track has', async () => {
  const { from, factory } = await start(
    'youtube',
    [track('s1', 'Alpha', { entryId: 'se1' }), { ...liveAlpha, id: 'sx', entryId: 'se2' }],
    [track('d1', 'Alpha', { entryId: 'de1' }), track('d2', 'Alpha', { entryId: 'de2' })],
    { source: [track('sc', 'Alpha', alpha)] },
    { mode: 'mirror' },
  )
  assert.equal((await engine.previewPair('pair', factory)).removals.length, 1)
  lagging(from)
  await replaceLive(factory, 'sc', 'se2')
  assert.deepEqual((await savedPlan()).removals, [])
})

test('a recording chosen long after a late reading is still one to add', async (t) => {
  const { to, factory } = await start(
    'apple',
    [
      track('s1', 'Alpha', { entryId: 'se1', ...alpha }),
      track('s2', 'Alpha (Unplugged)', { entryId: 'se2' }),
    ],
    [liveAlpha],
    { destination: [...releases, liveAlpha] },
  )
  await saveMemory('pair', { ...(await readMemory('pair')), links: { s1: 'dx' } })
  await engine.previewPair('pair', factory)
  // The new recording is listed, and so is the old one.
  lateReadings(to, 'additions')
  await replaceLive(factory, 'dc')
  await engine.previewPair('pair', factory)
  // The search for the second track found the live recording.
  const state = await readState()
  state.plans.at(-1)!.additions[0].candidates = [liveAlpha]
  await saveState(state)
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 11 * 60_000 })
  await engine.resolveMatch((await savedPlan()).id, 's2', 'dx')
  assert.deepEqual(
    (await savedPlan()).additions.map((match) => [match.source.id, match.target?.id]),
    [['s2', 'dx']],
  )
  assert.equal((await readMemory('pair')).shared, undefined)
})

for (const [leading, listed, count] of [
  ['youtube', 'nothing', 4],
  ['youtube', 'additions', 4],
  // Apple Music keeps the old entry until a person removes it.
  ['apple', 'nothing', 5],
  ['apple', 'additions', 5],
] as const)
  test(`the number of tracks is right during a late reading (${leading}, ${listed} listed)`, async () => {
    const { from, replaceSong } = await fourSongs('source', leading)
    lateReadings(from, listed)
    await replaceSong(0)
    assert.equal(from.records.length, count)
    assert.equal((await readState()).pairs[0].trackCount, count)
  })

test('after an apply the comparison is as new as the apply', async () => {
  const { factory } = await start('apple', [track('s1', 'Beta', { entryId: 'se1' })], [], {
    destination: [track('db', 'Beta')],
  })
  const plan = await engine.previewPair('pair', factory)
  await new Promise((done) => setTimeout(done, 5))
  await engine.applyPlan(plan.id, factory)
  const pair = (await readState()).pairs[0]
  assert.notEqual(pair.syncedAt, plan.createdAt)
  assert.equal(engine.compare(await readMemory('pair')).checkedAt, pair.syncedAt)
})

test('a late replacement on the playlist copied to does not change the number of tracks', async () => {
  const { to, replaceSong } = await fourSongs('destination', 'apple')
  lateReadings(to, 'nothing')
  await replaceSong(0)
  assert.equal((await readState()).pairs[0].trackCount, 4)
})
