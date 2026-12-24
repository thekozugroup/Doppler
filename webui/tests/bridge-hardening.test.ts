import { after, afterEach, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { Match, Pair, Plan, Track } from '../lib/bridge/types.ts'
import type { MusicProvider } from '../lib/bridge/providers.ts'
import type { AiItem, AiResult } from '../lib/bridge/ai.ts'

const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'gamdl-hardening-'))
process.env.CONFIG_DIR = directory
// Retries wait no time at all under test.
process.env.NODE_ENV = 'test'
process.env.GOOGLE_CLIENT_ID = 'client'
process.env.GOOGLE_CLIENT_SECRET = 'secret'
delete process.env.YOUTUBE_DAILY_QUOTA
const engine = await import('../lib/bridge/engine.ts')
const storage = await import('../lib/bridge/storage.ts')
const providers = await import('../lib/bridge/providers.ts')
const ai = await import('../lib/bridge/ai.ts')
const { normalize } = await import('../lib/bridge/matching.ts')
const { cleanRules, DEFAULT_RULES } = await import('../lib/bridge/rules.ts')
const { parseAction } = await import('../lib/bridge/errors.ts')
const { AppleProvider, YoutubeProvider, QuotaError, ServiceError } = providers
const { readState, saveState, readMemory, saveMemory, readQuota, spendQuota, locked } = storage

const bridge = path.join(directory, 'bridge')
const lock = path.join(bridge, '.operation-lock')
const originalFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = originalFetch
})
after(async () => {
  await fs.rm(directory, { recursive: true, force: true })
})

const pair: Pair = {
  id: 'pair',
  name: 'Mix',
  source: 'apple',
  sourceId: 'source',
  destinationId: 'destination',
  sourceName: 'Mix',
  destinationName: 'Mix',
  mode: 'mirror',
  interval: 3600,
  enabled: true,
}
const track = (id: string, title = id, extra: Partial<Track> = {}): Track => ({
  id,
  title,
  artist: 'Artist',
  ...extra,
})
class Fake implements MusicProvider {
  records: Track[]
  catalog: Track[]
  searches: string[] = []
  added: Array<{ id: string; position?: number }> = []
  removed: string[] = []
  canRemove = true
  freeSearch = false
  /** Searches allowed before the service stops answering. */
  failSearchAfter = Infinity
  /** The service stops listing playlists once something was added. */
  failTracksAfterAdd = false
  private broken = false
  constructor(records: Track[], catalog: Track[] = []) {
    this.records = records
    this.catalog = catalog
  }
  async listPlaylists() {
    return []
  }
  async tracks() {
    if (this.broken)
      throw new Error('YouTube Music could not be reached. Check the connection, then try again.')
    return this.records.map((item) => ({ ...item }))
  }
  async search(source: Track) {
    if (this.searches.length >= this.failSearchAfter)
      throw new Error('YouTube Music could not be reached. Check the connection, then try again.')
    this.searches.push(source.id)
    return this.catalog.filter((item) => normalize(item.title) === normalize(source.title))
  }
  async searchText(): Promise<Track[]> {
    return []
  }
  async add(_id: string, target: Track, position?: number) {
    this.added.push({ id: target.id, position })
    const entry = { ...target, entryId: `entry-${target.id}` }
    if (position === undefined) this.records.push(entry)
    else this.records.splice(position, 0, entry)
    if (this.failTracksAfterAdd) this.broken = true
  }
  async remove(_id: string, target: Track) {
    this.removed.push(target.entryId || target.id)
    this.records = this.records.filter((item) => item.entryId !== target.entryId)
  }
}
const factoryFor = (source: Fake, destination: Fake) => async (provider: string) =>
  provider === pair.source ? source : destination
const save = (overrides: Partial<Pair> = {}) =>
  saveState({ pairs: [{ ...pair, ...overrides }], plans: [], events: [] })
const model = { enabled: true, preset: 'custom', baseUrl: 'http://model', model: 'm', apiKey: '' }
beforeEach(async () => {
  await fs.rm(bridge, { recursive: true, force: true })
  await save()
})

// --- Engine ------------------------------------------------------------------

test('a recording a person chose and kept is not moved by the decision model', async () => {
  const source = new Fake([track('one')])
  const destination = new Fake(
    [],
    [
      track('hits', 'one', { album: 'Greatest Hits' }),
      track('orig', 'one', { album: 'First', releaseDate: '1980' }),
      track('alt', 'one', { album: 'Second', releaseDate: '1981' }),
    ],
  )
  const factory = factoryFor(source, destination)
  let plan = await engine.previewPair(pair.id, factory)
  plan = await engine.resolveMatch(plan.id, 'one', 'hits', 0)
  plan = await engine.acceptMatch(plan.id, 'one', 0)
  assert.equal(plan.additions[0].target?.id, 'hits')
  const doubting = async (items: AiItem[]): Promise<AiResult[]> =>
    items.map((item) => ({
      status: 'suspect',
      by: 'model',
      issues: ['Compilation album'],
      pick: item.candidates.findIndex((candidate) => candidate.id === 'alt'),
    }))
  const state = await readState()
  const checked = await engine.analyse(state.pairs[0], source, destination, {
    memory: await readMemory(pair.id),
    ai: model,
    verify: doubting,
    rules: DEFAULT_RULES,
  })
  const [match] = checked.plan.additions
  assert.equal(match.target?.id, 'hits')
  assert.equal(match.pickedByModel, undefined)
  // The model's doubt is still shown, and the person's decision still stands.
  assert.equal(match.verdict?.status, 'suspect')
  assert.equal(match.verdict?.by, 'model')
  assert.equal(match.verdict?.accepted, true)

  // A choice alone, without keeping it, also stays where the person put it.
  const chosenOnly = await engine.analyse(
    { ...state.pairs[0], accepted: [] },
    source,
    destination,
    { memory: await readMemory(pair.id), ai: model, verify: doubting, rules: DEFAULT_RULES },
  )
  assert.equal(chosenOnly.plan.additions[0].target?.id, 'hits')
  assert.equal(chosenOnly.plan.additions[0].verdict?.accepted, undefined)

  // Where nobody chose, the model may still move the match.
  const untouched = await engine.analyse({ ...pair }, source, destination, {
    ai: model,
    verify: doubting,
    rules: DEFAULT_RULES,
  })
  assert.equal(untouched.plan.additions[0].target?.id, 'alt')
  assert.equal(untouched.plan.additions[0].pickedByModel, true)
})

test('applying keeps the identity of a withdrawn destination entry', async () => {
  const source = new Fake([track('a', 'Alpha'), track('b', 'Beta')])
  const destination = new Fake([track('ya', 'Alpha', { entryId: 'e1' })], [track('yb', 'Beta')])
  const factory = factoryFor(source, destination)
  await engine.previewPair(pair.id, factory)
  // The service withdraws the entry, the way YouTube reports it.
  destination.records[0] = {
    id: 'ya',
    title: 'Deleted video',
    artist: '',
    entryId: 'e1',
    unavailable: true,
  }
  let plan = await engine.previewPair(pair.id, factory)
  assert.deepEqual(
    plan.additions.map((match) => match.source.title),
    ['Beta'],
  )
  await engine.applyPlan(plan.id, factory)
  const kept = (await readMemory(pair.id)).destination[0]
  assert.deepEqual([kept.title, kept.entryId, kept.unavailable], ['Alpha', 'e1', true])
  plan = await engine.previewPair(pair.id, factory)
  assert.deepEqual(plan.additions, [])
  assert.deepEqual(plan.removals, [])
  assert.deepEqual(
    plan.issues?.map((issue) => [issue.kind, issue.was?.title]),
    [['unavailable', 'Alpha']],
  )
})

test('an automatic mirror never empties the destination', async () => {
  await save({ auto: 'all' })
  const five = [1, 2, 3, 4, 5].map((n) => track(`y${n}`, `T${n}`, { entryId: `e${n}` }))
  // The source reads empty.
  let destination = new Fake(five.map((item) => ({ ...item })))
  await engine.runScheduled(pair.id, factoryFor(new Fake([]), destination))
  assert.deepEqual(destination.removed, [])
  assert.equal((await readState()).plans[0].removals.length, 5)
  // The source holds other tracks only, so every destination entry would go.
  await save({ auto: 'all' })
  destination = new Fake(five.map((item) => ({ ...item })))
  await engine.runScheduled(pair.id, factoryFor(new Fake([track('new')]), destination))
  assert.deepEqual(destination.removed, [])
  // A person may still apply those removals after reading them.
  const plan = (await readState()).plans[0]
  await engine.skipMatch(plan.id, 'new', 0)
  const reviewed = (await readState()).plans[0]
  await engine.applyPlan(reviewed.id, factoryFor(new Fake([track('new')]), destination))
  assert.equal(destination.removed.length, 5)
  // With something in common, a small automatic removal still happens.
  await save({ auto: 'all' })
  destination = new Fake(five.map((item) => ({ ...item })))
  await engine.runScheduled(pair.id, factoryFor(new Fake([track('s1', 'T1')]), destination))
  assert.deepEqual(destination.removed, ['e2', 'e3', 'e4', 'e5'])
})

test('an automatic mirror removes nothing while a track to add is still to decide', async () => {
  await save({ auto: 'all' })
  // "Perfect" has no certain recording, and the acoustic one already on the
  // destination is listed as a removal. It may be the one the person picks.
  const records = () => [
    track('yk', 'Keep', { entryId: 'e-keep' }),
    track('yp', 'Perfect (Acoustic)', { entryId: 'e-perfect' }),
  ]
  const source = () => new Fake([track('k', 'Keep'), track('n', 'New'), track('p', 'Perfect')])
  let destination = new Fake(records(), [track('yn', 'New', { album: 'Album' })])
  await engine.runScheduled(pair.id, factoryFor(source(), destination))
  assert.deepEqual(
    destination.added.map((item) => item.id),
    ['yn'],
  )
  assert.deepEqual(destination.removed, [])
  let state = await readState()
  assert.equal(state.plans[0].state, 'pending')
  assert.deepEqual(
    state.plans[0].removals.map((item) => item.entryId),
    ['e-perfect'],
  )
  // To decide: the recording for "Perfect", and the acoustic entry the
  // library rules flag. The removal that waits is named once, and is not
  // counted as ready to apply as well.
  assert.equal(
    state.events[0].message,
    'Automatically added 1 track. 1 removal waits until every track to add is decided, because a track to remove may be the recording one of them needs. 2 to decide.',
  )
  // Nothing to add and one addition waiting: the removal is still not made.
  await save({ auto: 'all' })
  destination = new Fake([...records(), track('yn', 'New', { entryId: 'e-new' })])
  await engine.runScheduled(pair.id, factoryFor(source(), destination))
  assert.deepEqual(destination.removed, [])
  // Activity says why the run changed nothing.
  state = await readState()
  assert.deepEqual(
    state.events.map((event) => event.message),
    ['Nothing applied: 1 to decide, 1 removal waits until it is decided.'],
  )
  // The next runs find the same changes waiting and do not say it again.
  await engine.runScheduled(pair.id, factoryFor(source(), destination))
  await engine.runScheduled(pair.id, factoryFor(source(), destination))
  assert.equal((await readState()).events.length, 1)
  // Once every addition of the check is made, the removal is made with them.
  // The searches saved by the runs above are dropped, so "Perfect" is searched for again.
  await fs.rm(bridge, { recursive: true, force: true })
  await save({ auto: 'all' })
  destination = new Fake(records(), [
    track('yn', 'New', { album: 'Album' }),
    track('ys', 'Perfect', { album: 'Album' }),
  ])
  await engine.runScheduled(pair.id, factoryFor(source(), destination))
  assert.deepEqual(
    destination.added.map((item) => item.id),
    ['yn', 'ys'],
  )
  assert.deepEqual(destination.removed, ['e-perfect'])
  // The flagged acoustic entry went with the removal, so it is no longer a
  // problem to decide.
  state = await readState()
  assert.equal(state.events[0].message, 'Automatically added 2 tracks, removed 1 track.')
  assert.deepEqual(state.plans[0].issues, [])
  assert.equal(state.plans[0].state, 'applied')
})

test('a track already on the destination under a video title or a shorter credit is not a change', async () => {
  const source = new Fake([
    track('a', 'Otis', { artist: 'JAY-Z & Kanye West', duration: 178 }),
    track('d', 'Perfect', { artist: 'Ed Sheeran' }),
    track('b', 'Must Be the Moon', { artist: '!!!' }),
  ])
  const destination = new Fake([
    track('ya', 'Otis', { artist: 'Kanye West', entryId: 'e1', duration: 180 }),
    track('yd', 'Perfect (Official Lyric Video)', { artist: 'Ed Sheeran', entryId: 'e2' }),
    track('yb', 'Must Be the Moon', { artist: '!!!', entryId: 'e3' }),
  ])
  const plan = await engine.previewPair(pair.id, factoryFor(source, destination))
  assert.equal(plan.unchanged, 3)
  assert.deepEqual(plan.additions, [])
  assert.deepEqual(plan.removals, [])
})

test('a check that fails midway keeps the searches it made', async () => {
  const source = new Fake([track('a'), track('b'), track('c')])
  const destination = new Fake([], [track('ya', 'a'), track('yb', 'b'), track('yc', 'c')])
  destination.failSearchAfter = 2
  const factory = factoryFor(source, destination)
  await assert.rejects(engine.previewPair(pair.id, factory), /could not be reached/)
  assert.deepEqual(Object.keys((await readMemory(pair.id)).searches || {}).sort(), ['a', 'b'])
  destination.failSearchAfter = Infinity
  const plan = await engine.previewPair(pair.id, factory)
  assert.deepEqual(destination.searches, ['a', 'b', 'c'])
  assert.deepEqual(
    plan.additions.map((match) => match.target?.id),
    ['ya', 'yb', 'yc'],
  )
})

test('a saved search is used for seven days and made again after that', async () => {
  const source = new Fake([track('a')])
  const destination = new Fake([], [track('ya', 'a'), track('yb', 'a')])
  const factory = factoryFor(source, destination)
  await engine.previewPair(pair.id, factory)
  await engine.previewPair(pair.id, factory)
  assert.equal(destination.searches.length, 1)
  const age = async (days: number) => {
    const memory = await readMemory(pair.id)
    memory.searches!.a.at = new Date(Date.now() - days * 24 * 3600_000).toISOString()
    await saveMemory(pair.id, memory)
  }
  await age(6.9)
  await engine.previewPair(pair.id, factory)
  assert.equal(destination.searches.length, 1)
  await age(7.1)
  await engine.previewPair(pair.id, factory)
  assert.equal(destination.searches.length, 2)
})

test('the same recording listed twice is searched for once', async () => {
  const source = new Fake([track('a'), track('a')])
  const destination = new Fake([], [track('ya', 'a')])
  const plan = await engine.previewPair(pair.id, factoryFor(source, destination))
  assert.deepEqual(destination.searches, ['a'])
  assert.equal(plan.additions.length, 2)
  assert.deepEqual(
    plan.additions.map((match) => match.target?.id),
    ['ya', 'ya'],
  )
})

test('the decision model is sent at most sixty recordings a check, and the rest later', async () => {
  const seventy = Array.from({ length: 70 }, (_, n) => track(`t${n}`, `Title ${n}`))
  const source = new Fake(seventy)
  const destination = new Fake(seventy.map((item) => ({ ...item, entryId: `e-${item.id}` })))
  const sizes: number[] = []
  const verify = async (items: AiItem[]): Promise<AiResult[]> => {
    sizes.push(items.length)
    return items.map(() => ({ status: 'verified', by: 'model', issues: [] }))
  }
  let memory = await readMemory(pair.id)
  for (let round = 0; round < 4; round++)
    memory = (
      await engine.analyse(pair, source, destination, {
        memory,
        ai: model,
        verify,
        rules: DEFAULT_RULES,
      })
    ).memory
  // 140 playlist entries: sixty, sixty, twenty, then nothing left to ask.
  assert.deepEqual(sizes, [60, 60, 20, 0])
  assert.equal(Object.keys(memory.verdicts).length, 140)

  // More additions than the budget: the first sixty are asked about, the
  // others keep the verdict of the built-in checks.
  const many = Array.from({ length: 65 }, (_, n) => track(`s${n}`, `New ${n}`))
  const catalog = many.map((item) => track(`c-${item.id}`, item.title))
  sizes.length = 0
  const { plan } = await engine.analyse(pair, new Fake(many), new Fake([], catalog), {
    ai: model,
    verify,
    rules: DEFAULT_RULES,
  })
  assert.deepEqual(sizes, [60])
  assert.equal(plan.additions[59].verdict?.by, 'model')
  assert.equal(plan.additions[60].verdict?.by, 'rules')
})

test('a live entry is offered the studio recording as its replacement', async () => {
  const live = track('L', 'Hotel California (Live)', {
    artist: 'Eagles',
    entryId: 'e-live',
    isrc: 'USAAA1111111',
  })
  const source = new Fake([{ ...live }])
  const destination = new Fake(
    [{ ...live }],
    [
      track('u', 'Unrelated Old Song', { artist: 'Eagles', album: 'First', releaseDate: '1972' }),
      track('g', 'Hotel California', {
        artist: 'Eagles',
        album: 'Greatest Hits',
        releaseDate: '1982',
        isrc: 'USAAA3333333',
      }),
      track('o', 'Hotel California', {
        artist: 'Eagles',
        album: 'Hotel California',
        releaseDate: '1976',
        isrc: 'USAAA2222222',
      }),
    ],
  )
  // The fake finds by exact title, as a service would for the plain title.
  destination.search = async () => destination.catalog
  destination.freeSearch = true
  const { plan } = await engine.analyse(pair, source, destination, { rules: DEFAULT_RULES })
  const issue = plan.issues?.find((item) => item.side === 'destination')
  assert.equal(issue?.kind, 'not-original')
  assert.equal(issue?.suggestedId, 'o')
  assert.deepEqual(
    issue?.candidates.map((item) => item.id),
    ['o', 'g', 'u'],
  )
})

test('replacing a source entry works, and a failed re-check does not undo the report', async () => {
  await save({ source: 'youtube' })
  const source = new Fake(
    [track('ya', 'Alpha', { entryId: 'e1' }), track('yb', 'Beta', { entryId: 'e2' })],
    [track('ya2', 'Alpha', { album: 'First' })],
  )
  const destination = new Fake([track('a', 'Alpha'), track('b', 'Beta')])
  destination.canRemove = false
  const factory = async (provider: string) => (provider === 'youtube' ? source : destination)
  await engine.previewPair(pair.id, factory)
  source.records[0] = {
    id: 'ya',
    title: 'Deleted video',
    artist: '',
    entryId: 'e1',
    unavailable: true,
  }
  let plan = await engine.previewPair(pair.id, factory)
  const issue = plan.issues!.find((item) => item.side === 'source')!
  assert.equal(issue.kind, 'unavailable')
  plan = await engine.findReplacements(plan.id, issue.id, factory)
  assert.deepEqual(
    plan.issues![0].candidates.map((item) => item.id),
    ['ya2'],
  )
  // The service stops answering right after the replacement is written.
  source.failTracksAfterAdd = true
  const result = await engine.repairIssue(plan.id, issue.id, 'ya2', factory)
  assert.deepEqual(source.added, [{ id: 'ya2', position: 0 }])
  assert.deepEqual(source.removed, ['e1'])
  assert.equal(result.recheckFailed, true)
  assert.equal(result.plan, undefined)
  assert.equal(result.manualRemoval, false)
  assert.match(result.message || '', /^The track was replaced, but .* Select Check now/)
  const state = await readState()
  // The replacement is on record, the old preview is gone, and the pair says why.
  assert.match(state.events[0].message, /^Replaced “Alpha”/)
  assert.equal(state.events[0].status, 'success')
  assert.deepEqual(state.plans, [])
  assert.match(state.pairs[0].error || '', /could not be reached/)
  // The lock is free again.
  await locked(async () => undefined)
})

test('a replacement on a service that cannot remove says so, with the new preview', async () => {
  const source = new Fake(
    [track('a', 'Alpha (Live)', { entryId: 'e1' })],
    [track('a2', 'Alpha', { album: 'First' })],
  )
  source.canRemove = false
  source.freeSearch = true
  source.search = async () => source.catalog
  const destination = new Fake([track('ya', 'Alpha (Live)', { entryId: 'd1' })])
  const factory = factoryFor(source, destination)
  const plan = await engine.previewPair(pair.id, factory)
  const issue = plan.issues!.find((item) => item.side === 'source')!
  assert.equal(issue.suggestedId, 'a2')
  const result = await engine.repairIssue(plan.id, issue.id, 'a2', factory)
  assert.equal(result.manualRemoval, true)
  assert.equal(result.recheckFailed, undefined)
  assert.equal(result.plan?.state, 'pending')
  assert.deepEqual(source.removed, [])
  // The old source entry waits to be removed by hand. Until then it is not
  // a problem again and is not copied over; the replacement has its place.
  assert.deepEqual(
    result.plan?.issues?.filter((item) => item.side === 'source'),
    [],
  )
  assert.deepEqual([result.plan?.additions, result.plan?.removals], [[], []])
  const memory = await readMemory(pair.id)
  assert.equal(memory.links.a2, 'ya')
  assert.deepEqual(
    memory.replaced?.map(({ at, recording: _name, ...record }) => [
      record,
      Number.isFinite(Date.parse(at || '')),
    ]),
    [[{ side: 'source', entryId: 'e1', id: 'a', by: 'a2' }, true]],
  )
  await assert.rejects(
    engine.repairIssue(result.plan!.id, result.plan!.issues![0]?.id || 'none', 'a2', factory),
    /no longer listed|already in the playlist|Choose a replacement/,
  )
  assert.equal(source.added.length, 1)
})

/** A pair that copies to Apple Music, where the old "Alpha" is from a compilation. */
const toApple = () => {
  const source = new Fake([
    track('ya', 'Alpha', { entryId: 's1' }),
    track('yb', 'Beta', { entryId: 's2' }),
  ])
  const destination = new Fake(
    [
      track('a', 'Alpha', { entryId: 'd1', album: 'Greatest Hits', releaseDate: '1990' }),
      track('b', 'Beta', { entryId: 'd2', album: 'Second', releaseDate: '1984' }),
    ],
    [track('a2', 'Alpha', { album: 'First', releaseDate: '1984' })],
  )
  destination.freeSearch = true
  destination.search = async () => destination.catalog
  const factory = async (provider: string) => (provider === 'youtube' ? source : destination)
  return { source, destination, factory }
}

test('where the old entry cannot be removed, it becomes a removal to make by hand', async () => {
  for (const mode of ['mirror', 'add'] as const) {
    await save({ source: 'youtube', mode })
    const { destination, factory } = toApple()
    destination.canRemove = false
    // Apple Music adds at the end, whatever position is asked for.
    destination.add = async (_id, target) => {
      destination.added.push({ id: target.id })
      destination.records.push({ ...target, entryId: `entry-${target.id}` })
    }
    const plan = await engine.previewPair(pair.id, factory)
    assert.deepEqual(plan.removals, [])
    const issue = plan.issues!.find((item) => item.side === 'destination')!
    assert.equal(issue.kind, 'not-original')
    assert.equal(issue.now?.id, 'a')
    assert.equal(issue.suggestedId, 'a2')
    const result = await engine.repairIssue(plan.id, issue.id, 'a2', factory)
    assert.equal(result.manualRemoval, true)
    assert.deepEqual(
      destination.records.map((item) => item.id),
      ['a', 'b', 'a2'],
    )
    // The old entry is the one to remove, by hand; the replacement is not an
    // extra, and nothing is left to decide about the old entry.
    const next = result.plan!
    assert.deepEqual(
      next.removals.map((item) => item.id),
      ['a'],
      mode,
    )
    assert.match(next.blocked || '', /^Apple Music does not let apps remove playlist tracks\./)
    assert.equal(/additions only/.test(next.blocked || ''), false)
    assert.deepEqual(next.issues, [])
    assert.deepEqual(next.additions, [])
    assert.equal(next.unchanged, 2)
    const memory = await readMemory(pair.id)
    assert.equal(memory.links.ya, 'a2')
    assert.deepEqual(
      memory.replaced?.map(({ at: _at, recording: _name, ...record }) => record),
      [{ side: 'destination', entryId: 'd1', id: 'a', by: 'a2' }],
    )
    // The removal says why it is listed and where the track is.
    assert.deepEqual(
      next.removals.map((item) => [item.replaced, item.position]),
      [[true, 0]],
    )
    const rows = engine.compare(memory).rows
    assert.deepEqual(
      rows.map((row) => [row.state, row.source?.id, row.destination?.id]),
      [
        ['moved', 'ya', 'a2'],
        ['same', 'yb', 'b'],
        ['extra', undefined, 'a'],
      ],
    )
    // A later check says the same, and still offers nothing to replace.
    const again = await engine.previewPair(pair.id, factory)
    assert.deepEqual(
      again.removals.map((item) => item.id),
      ['a'],
    )
    assert.deepEqual(again.issues, [])
    assert.equal(destination.added.length, 1)
    // Once the person has removed the old entry, the pair is in sync.
    destination.records = destination.records.filter((item) => item.id !== 'a')
    const done = await engine.previewPair(pair.id, factory)
    assert.deepEqual(
      [done.removals, done.additions, done.issues, done.blocked],
      [[], [], [], undefined],
    )
    assert.equal((await readMemory(pair.id)).replaced, undefined)
  }
})

test('a replacement that is already in the playlist is used, not added again (Apple Music)', async () => {
  for (const mode of ['mirror', 'add'] as const) {
    await fs.rm(bridge, { recursive: true, force: true })
    await save({ source: 'youtube', mode })
    const { destination, factory } = toApple()
    destination.canRemove = false
    // The playlist already holds the recording that is suggested.
    destination.records.push(track('a2', 'Alpha', { entryId: 'd3', album: 'First' }))
    const plan = await engine.previewPair(pair.id, factory)
    const issue = plan.issues!.find((item) => item.now?.id === 'a')!
    assert.equal(issue.suggestedId, 'a2')
    // Before the decision the good copy is an extra: listed for removal when mirroring.
    assert.deepEqual(
      plan.removals.map((item) => [item.id, item.replaced, item.position]),
      mode === 'mirror' ? [['a2', undefined, 2]] : [],
    )
    const result = await engine.repairIssue(plan.id, issue.id, 'a2', factory)
    assert.equal(result.keptExisting, true)
    assert.equal(result.manualRemoval, true)
    // Nothing is written: Apple Music cannot remove, and nothing is added.
    assert.deepEqual([destination.added, destination.removed], [[], []])
    const next = result.plan!
    // The old entry is the removal to make by hand. The copy that stays is linked, not listed.
    assert.deepEqual(
      next.removals.map((item) => [item.id, item.entryId, item.replaced, item.position]),
      [['a', 'd1', true, 0]],
      mode,
    )
    assert.deepEqual([next.additions, next.issues], [[], []])
    assert.equal(next.unchanged, 2)
    const memory = await readMemory(pair.id)
    assert.equal(memory.links.ya, 'a2')
    assert.deepEqual(
      memory.replaced?.map(({ at: _at, recording: _name, ...record }) => record),
      [{ side: 'destination', entryId: 'd1', id: 'a', by: 'a2' }],
    )
    assert.equal(
      (await readState()).events[0].message,
      'Kept the recording of “Alpha” that was already in the playlist. Remove the old track yourself in Apple Music.',
    )
    // Later checks say the same, and nothing is ever added for it.
    const again = await engine.previewPair(pair.id, factory)
    assert.deepEqual(
      again.removals.map((item) => item.id),
      ['a'],
    )
    assert.deepEqual([again.additions, again.issues], [[], []])
    // Once the person has removed the old entry, the pair is in sync.
    destination.records = destination.records.filter((item) => item.id !== 'a')
    const done = await engine.previewPair(pair.id, factory)
    assert.deepEqual(
      [done.removals, done.additions, done.issues, done.blocked],
      [[], [], [], undefined],
    )
    assert.equal((await readMemory(pair.id)).replaced, undefined)
    assert.equal(destination.added.length, 0)
  }
})

test('a replacement that is already in the playlist is used, and the old entry removed (YouTube Music)', async () => {
  for (const mode of ['mirror', 'add'] as const) {
    await fs.rm(bridge, { recursive: true, force: true })
    await save({ source: 'apple', mode })
    const { source, destination } = toApple()
    const factory = factoryFor(source, destination)
    destination.records.push(track('a2', 'Alpha', { entryId: 'd3', album: 'First' }))
    const plan = await engine.previewPair(pair.id, factory)
    const issue = plan.issues!.find((item) => item.now?.id === 'a')!
    const result = await engine.repairIssue(plan.id, issue.id, 'a2', factory)
    assert.equal(result.keptExisting, true)
    assert.equal(result.manualRemoval, false)
    assert.deepEqual(destination.added, [])
    assert.deepEqual(destination.removed, ['d1'])
    assert.deepEqual(
      destination.records.map((item) => item.entryId),
      ['d2', 'd3'],
    )
    const next = result.plan!
    assert.deepEqual(
      [next.removals, next.additions, next.issues, next.blocked],
      [[], [], [], undefined],
      mode,
    )
    const memory = await readMemory(pair.id)
    assert.equal(memory.links.ya, 'a2')
    assert.equal(memory.replaced, undefined)
    assert.equal(
      (await readState()).events[0].message,
      'Kept the recording of “Alpha” that was already in the playlist and removed the old one.',
    )
  }
})

test('where the old entry can be removed, a replacement is made in place and ends in sync', async () => {
  await save({ source: 'apple' })
  const { source, destination } = toApple()
  const factory = factoryFor(source, destination)
  const plan = await engine.previewPair(pair.id, factory)
  const issue = plan.issues!.find((item) => item.side === 'destination')!
  const result = await engine.repairIssue(plan.id, issue.id, 'a2', factory)
  assert.equal(result.manualRemoval, false)
  assert.deepEqual(destination.added, [{ id: 'a2', position: 0 }])
  assert.deepEqual(destination.removed, ['d1'])
  assert.deepEqual(
    destination.records.map((item) => item.id),
    ['a2', 'b'],
  )
  const next = result.plan!
  assert.deepEqual(
    [next.removals, next.additions, next.issues, next.blocked, next.outOfOrder],
    [[], [], [], undefined, 0],
  )
  const memory = await readMemory(pair.id)
  assert.equal(memory.links.ya, 'a2')
  assert.equal(memory.replaced, undefined)
})

test('a problem track is replaced where it is now, after an apply moved it', async () => {
  const source = new Fake([track('b', 'Beta'), track('c', 'Gamma')])
  const destination = new Fake(
    [
      track('yx', 'Extra', { entryId: 'e0' }),
      track('yb', 'Beta', { entryId: 'e1', album: 'Greatest Hits', releaseDate: '1990' }),
    ],
    [
      track('yb2', 'Beta', { album: 'First', releaseDate: '1984' }),
      track('yc', 'Gamma', { album: 'Third', releaseDate: '1984' }),
    ],
  )
  destination.freeSearch = true
  destination.search = async (wanted: Track) =>
    destination.catalog.filter((item) => item.title === wanted.title)
  const factory = factoryFor(source, destination)
  const plan = await engine.previewPair(pair.id, factory)
  assert.equal(plan.issues![0].position, 1)
  // The apply removes "Extra", so the flagged entry moves up one place.
  assert.deepEqual(await engine.applyPlan(plan.id, factory), { added: 1, removed: 1, left: 0 })
  const state = await readState()
  assert.equal(state.plans[0].state, 'pending')
  assert.equal(state.plans[0].issues![0].position, 0)
  await engine.repairIssue(state.plans[0].id, state.plans[0].issues![0].id, 'yb2', factory)
  assert.deepEqual(destination.removed, ['e0', 'e1'])
  assert.deepEqual(
    destination.records.map((item) => item.id),
    ['yb2', 'yc'],
  )
})

test('problem tracks left after an apply that could not be read again are not called applied', async () => {
  const source = new Fake([track('a', 'Alpha'), track('b', 'Beta')])
  const destination = new Fake(
    [track('ya', 'Alpha', { entryId: 'e1', album: 'Greatest Hits', releaseDate: '1990' })],
    [track('yb', 'Beta', { album: 'Album' })],
  )
  const factory = factoryFor(source, destination)
  const plan = await engine.previewPair(pair.id, factory)
  assert.equal(plan.issues?.length, 1)
  destination.failTracksAfterAdd = true
  assert.deepEqual(await engine.applyPlan(plan.id, factory), { added: 1, removed: 0, left: 0 })
  const state = await readState()
  assert.equal(state.plans[0].state, 'failed')
  assert.equal(
    state.plans[0].error,
    'Added 1 track, but the playlist could not be read again afterwards. 1 problem track still waits. Select Check now.',
  )
  assert.equal(
    state.events[0].message,
    'Added 1 track. The playlist could not be read again afterwards. Select Check now.',
  )
  assert.equal(state.events[0].status, 'error')
})

// --- The lock ------------------------------------------------------------------

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000)
const deadPid = () => spawnSync(process.execPath, ['-e', '']).pid
const writeOwner = (owner: { pid: number; host?: string; at: number; started?: string }) =>
  fs.writeFile(
    path.join(lock, 'owner.json'),
    JSON.stringify({ host: os.hostname(), token: 'other', ...owner }),
  )

test('a lock left by a process that is gone is taken over', async () => {
  // Written by a version that recorded no owner: only its age counts.
  await fs.mkdir(lock, { recursive: true })
  await assert.rejects(
    locked(async () => 'ran'),
    /Another check or change is still running/,
  )
  await fs.utimes(lock, minutesAgo(11), minutesAgo(11))
  assert.equal(await locked(async () => 'ran'), 'ran')
  await assert.rejects(fs.stat(lock), /ENOENT/)

  // The recorded process is no longer running on this machine.
  await fs.mkdir(lock)
  await writeOwner({ pid: deadPid(), at: Date.now() })
  assert.equal(await locked(async () => 'ran'), 'ran')

  // This process's own number, from before this process started: a restart.
  await fs.mkdir(lock)
  await writeOwner({ pid: process.pid, at: Date.now() - (process.uptime() + 60) * 1000 })
  assert.equal(await locked(async () => 'ran'), 'ran')
  assert.deepEqual(
    (await fs.readdir(bridge)).filter((name) => name.startsWith('.operation-lock')),
    [],
  )
})

test('a lock whose owner is running is never taken over before ten minutes', async () => {
  await fs.mkdir(lock, { recursive: true })
  // Another running process on this machine.
  await writeOwner({ pid: process.ppid, at: minutesAgo(9).getTime() })
  await assert.rejects(
    locked(async () => 'ran'),
    /still running/,
  )
  // A process on another machine cannot be looked up, so only age counts.
  await writeOwner({ pid: deadPid(), host: 'another-machine', at: minutesAgo(9).getTime() })
  await assert.rejects(
    locked(async () => 'ran'),
    /still running/,
  )
  await writeOwner({ pid: process.ppid, at: minutesAgo(11).getTime() })
  assert.equal(await locked(async () => 'ran'), 'ran')

  // Held by this process: a second caller is refused, and the lock survives it.
  let release = () => {}
  const held = locked(() => new Promise<void>((resolve) => (release = resolve)))
  await new Promise((resolve) => setTimeout(resolve, 20))
  await assert.rejects(
    locked(async () => 'ran'),
    /still running/,
  )
  await fs.stat(lock)
  release()
  await held
  await assert.rejects(fs.stat(lock), /ENOENT/)
})

test('a running owner keeps the lock past ten minutes while it refreshes it', async () => {
  const timing = storage.lockTiming
  const real = { ...timing }
  let now = Date.now()
  let beat: () => Promise<void> = async () => undefined
  let stopped = 0
  timing.now = () => now
  timing.every = (refresh) => {
    beat = refresh
    return () => void stopped++
  }
  const ownerAt = async () =>
    JSON.parse(await fs.readFile(path.join(lock, 'owner.json'), 'utf8')).at as number
  try {
    await locked(async () => {
      const refresh = beat
      // Nine minutes in, the minute timer fires; two minutes later the lock
      // is eleven minutes old and its time two.
      now += 9 * 60_000
      await refresh()
      assert.equal(await ownerAt(), now)
      now += 2 * 60_000
      await assert.rejects(
        locked(async () => 'ran'),
        /still running/,
      )
      assert.deepEqual(await fs.readdir(lock), ['owner.json'])
      // The owner stops refreshing. Ten minutes after its last time the lock
      // is taken over, although the process is still there.
      now += 9 * 60_000
      assert.equal(await locked(async () => 'ran'), 'ran')
      // A refresh that comes too late does not put the lock back.
      await refresh()
      await assert.rejects(fs.stat(lock), /ENOENT/)
      // Nor does it write into a lock that is another's by now.
      await locked(async () => {
        const taken = await fs.readFile(path.join(lock, 'owner.json'), 'utf8')
        now += 60_000
        await refresh()
        assert.equal(await fs.readFile(path.join(lock, 'owner.json'), 'utf8'), taken)
      })
    })
    // Each of the three holders stopped its timer.
    assert.equal(stopped, 3)
  } finally {
    Object.assign(timing, real)
  }
})

test('the refresh timer does not keep the process running and stops with the lock', async () => {
  const realSet = globalThis.setInterval
  const realClear = globalThis.clearInterval
  const timers: Array<{ ms: number; unref: number; cleared: boolean }> = []
  globalThis.setInterval = ((_fn: () => void, ms: number) => {
    const timer = { ms, unref: 0, cleared: false }
    timers.push(timer)
    return { unref: () => void timer.unref++, timer }
  }) as unknown as typeof setInterval
  globalThis.clearInterval = ((handle: { timer: { cleared: boolean } }) => {
    handle.timer.cleared = true
  }) as unknown as typeof clearInterval
  try {
    await locked(async () => {
      assert.deepEqual(timers, [{ ms: 60_000, unref: 1, cleared: false }])
    })
    await assert.rejects(
      locked(async () => {
        throw new Error('stopped midway')
      }),
      /stopped midway/,
    )
    assert.deepEqual(
      timers.map((timer) => timer.cleared),
      [true, true],
    )
  } finally {
    globalThis.setInterval = realSet
    globalThis.clearInterval = realClear
  }
})

test('releasing never removes a lock that is no longer the caller’s own', async () => {
  // Taken over while the first caller was still working.
  await locked(async () => {
    await writeOwner({ pid: process.ppid, at: Date.now() })
  })
  assert.equal(JSON.parse(await fs.readFile(path.join(lock, 'owner.json'), 'utf8')).token, 'other')
  await fs.rm(lock, { recursive: true })
  // The owner file is gone: whose directory this is cannot be told.
  await locked(async () => {
    await fs.rm(path.join(lock, 'owner.json'))
  })
  await fs.stat(lock)
  await fs.rm(lock, { recursive: true })
})

test('many callers taking over one abandoned lock run one at a time', async () => {
  await fs.mkdir(lock, { recursive: true })
  await writeOwner({ pid: deadPid(), at: Date.now() })
  let inside = 0
  let most = 0
  const results = await Promise.allSettled(
    Array.from({ length: 20 }, () =>
      locked(async () => {
        most = Math.max(most, ++inside)
        await fs.readdir(bridge)
        inside--
      }),
    ),
  )
  assert.equal(most, 1)
  assert.ok(results.some((result) => result.status === 'fulfilled'))
  for (const result of results)
    if (result.status === 'rejected') assert.match(String(result.reason), /still running/)
  assert.deepEqual(
    (await fs.readdir(bridge)).filter((name) => name.startsWith('.operation-lock')),
    [],
  )
})

test('one takeover at a time, and a marker left by a stopped takeover does not last', async () => {
  await fs.mkdir(lock, { recursive: true })
  await writeOwner({ pid: deadPid(), at: Date.now() })
  const marker = `${lock}.reclaim`
  await fs.mkdir(marker)
  // A takeover is in progress: the abandoned lock is not touched by a second caller.
  await assert.rejects(
    locked(async () => 'ran'),
    /still running/,
  )
  await fs.stat(marker)
  assert.equal(JSON.parse(await fs.readFile(path.join(lock, 'owner.json'), 'utf8')).token, 'other')
  // The takeover stopped midway. The next caller clears its old marker and
  // takes over in the same call.
  await fs.utimes(marker, minutesAgo(2), minutesAgo(2))
  assert.equal(await locked(async () => 'ran'), 'ran')
  assert.deepEqual(
    (await fs.readdir(bridge)).filter((name) => name.startsWith('.operation-lock')),
    [],
  )
})

test('a stale lock no longer stops a check', async () => {
  await fs.mkdir(lock, { recursive: true })
  await fs.utimes(lock, minutesAgo(30), minutesAgo(30))
  const plan = await engine.previewPair(pair.id, factoryFor(new Fake([]), new Fake([])))
  assert.equal(plan.state, 'pending')
})

// --- Requests ------------------------------------------------------------------

const apple = () =>
  new AppleProvider({ developerToken: 'developer', userToken: 'user', storefront: 'us' })
/** Answer each request with the next entry; the last one repeats. */
function answers(...list: Array<() => Response>): {
  calls: Array<{ url: string; method: string }>
} {
  const calls: Array<{ url: string; method: string }> = []
  globalThis.fetch = async (input, init) => {
    calls.push({ url: String(input), method: init?.method || 'GET' })
    return list[Math.min(calls.length, list.length) - 1]()
  }
  return { calls }
}
const status =
  (code: number, body: unknown = {}, headers: Record<string, string> = {}) =>
  () =>
    Response.json(body, { status: code, headers })
const googleError = (reason: string) => status(403, { error: { errors: [{ reason }] } })

test('an Apple entry without a name is unavailable, and is not searched for', async () => {
  const log = answers(
    status(200, {
      data: [
        { id: 'i.1', attributes: {} },
        { id: 'i.2', attributes: { name: 'Song', artistName: 'Artist' } },
      ],
    }),
  )
  const tracks = await apple().tracks('p.a')
  assert.deepEqual(
    tracks.map((item) => [item.title, item.unavailable]),
    [
      ['Unavailable track', true],
      ['Song', undefined],
    ],
  )
  assert.equal(log.calls.length, 1)
  await fs.rm(bridge, { recursive: true, force: true })
  await saveState({ pairs: [pair], plans: [], events: [] })
  const destination = new Fake([])
  const asked: string[] = []
  const search = destination.search.bind(destination)
  destination.search = async (wanted: Track, ...rest: unknown[]) => {
    asked.push(wanted.title)
    return (search as (...all: unknown[]) => Promise<Track[]>)(wanted, ...rest)
  }
  await engine.previewPair(pair.id, factoryFor(new Fake(tracks), destination))
  assert.deepEqual([...new Set(asked)], ['Song'])
})

test('YouTube sending the same page again ends the read instead of repeating it', async () => {
  await fs.rm(bridge, { recursive: true, force: true })
  // Ends by itself when the check is gone, so the test fails and does not hang.
  const log = answers(
    ...Array.from({ length: 4 }, () => status(200, { items: [], nextPageToken: 'again' })),
    status(200, { items: [] }),
  )
  await assert.rejects(
    new YoutubeProvider('token').listPlaylists(),
    /the same page of results twice/,
  )
  assert.equal(log.calls.length, 2)
})

test('Apple Music sending the same page again ends the read too', async () => {
  const next = '/v1/me/library/playlists?limit=100&offset=100'
  const log = answers(
    ...Array.from({ length: 4 }, () => status(200, { data: [], next })),
    status(200, { data: [] }),
  )
  await assert.rejects(apple().listPlaylists(), /the same page of results twice/)
  assert.equal(log.calls.length, 2)
})

test('a YouTube entry without its own id is not removed by guess', async () => {
  const log = answers(status(204))
  await assert.rejects(
    new YoutubeProvider('token').remove('yt', track('a', 'Song')),
    /no longer in the YouTube Music playlist/,
  )
  assert.equal(log.calls.length, 0)
})

test('a long search that is cut inside an emoji is still sent', async () => {
  await fs.rm(bridge, { recursive: true, force: true })
  // A lone half can also be in the middle, where the title came with one.
  const words = `\uD83C${'a'.repeat(198)}🎵 b`
  for (const search of [
    () => apple().searchText(words),
    () => new YoutubeProvider('token').searchText(words),
  ]) {
    const log = answers(status(200, { items: [], results: {} }))
    assert.deepEqual(await search(), [])
    const sent = new URL(log.calls[0].url).searchParams
    assert.equal(sent.get('term') ?? sent.get('q'), 'a'.repeat(198))
  }
})

test('a read is tried once more after a server error, a write never', async () => {
  let log = answers(status(503), status(200, { data: [] }))
  assert.deepEqual(await apple().listPlaylists(), [])
  assert.equal(log.calls.length, 2)

  log = answers(status(503))
  await assert.rejects(apple().listPlaylists(), /answered with an error \(503\)/)
  assert.equal(log.calls.length, 2)

  log = answers(status(503), status(204))
  await assert.rejects(apple().add('p.1', track('1')), /answered with an error \(503\)/)
  assert.deepEqual(
    log.calls.map((call) => call.method),
    ['POST'],
  )
})

test('too many requests: a read waits and tries once more, a write reports it', async () => {
  let log = answers(status(429, {}, { 'Retry-After': '120' }), status(200, { data: [] }))
  assert.deepEqual(await apple().listPlaylists(), [])
  assert.equal(log.calls.length, 2)

  log = answers(status(429))
  await assert.rejects(apple().listPlaylists(), /receiving too many requests\. Wait a few minutes/)
  assert.equal(log.calls.length, 2)

  log = answers(status(429), status(204))
  await assert.rejects(apple().add('p.1', track('1')), /receiving too many requests/)
  assert.equal(log.calls.length, 1)
})

test('a request that gets no answer is tried once more for a read, then explained', async () => {
  let calls = 0
  const timeout = async (): Promise<Response> => {
    calls++
    throw new DOMException('The operation timed out.', 'TimeoutError')
  }
  globalThis.fetch = timeout
  await assert.rejects(apple().listPlaylists(), /did not answer within 30 seconds/)
  assert.equal(calls, 2)
  calls = 0
  await assert.rejects(apple().add('p.1', track('1')), /did not answer within 30 seconds/)
  assert.equal(calls, 1)
  globalThis.fetch = async () => {
    throw new TypeError('fetch failed')
  }
  await assert.rejects(apple().listPlaylists(), /could not be reached\. Check the internet/)
})

test('other error answers say what to do and are not repeated', async () => {
  let log = answers(status(401))
  await assert.rejects(apple().listPlaylists(), /refused access\. Disconnect and reconnect/)
  assert.equal(log.calls.length, 1)
  log = answers(status(404))
  await assert.rejects(apple().tracks('p.1'), /could not find that playlist or track/)
  // The tracks once, and then whether the playlist itself is there.
  assert.equal(log.calls.length, 2)
  globalThis.fetch = async () => new Response('<html>', { status: 200 })
  await assert.rejects(apple().listPlaylists(), /sent an answer that could not be read/)
})

// --- YouTube allowance ---------------------------------------------------------

test('a short-term rate limit is not the daily allowance', async () => {
  for (const reason of ['rateLimitExceeded', 'userRateLimitExceeded']) {
    await fs.rm(bridge, { recursive: true, force: true })
    const log = answers(googleError(reason))
    await assert.rejects(new YoutubeProvider('token').listPlaylists(), (error: Error) => {
      assert.equal(error instanceof QuotaError, false)
      assert.match(error.message, /receiving too many requests\. Wait a few minutes/)
      return true
    })
    // A read is tried once more first.
    assert.equal(log.calls.length, 2)
    // A request that was turned away is not counted, so searching still works.
    assert.equal((await readQuota()).used, 0)
    const search = answers(status(200, { items: [] }))
    assert.deepEqual(await new YoutubeProvider('token').searchText('words'), [])
    assert.equal(search.calls.length, 1)
  }
  // The limit passes: the second attempt of a read succeeds.
  const log = answers(googleError('rateLimitExceeded'), status(200, { items: [] }))
  assert.deepEqual(await new YoutubeProvider('token').listPlaylists(), [])
  assert.equal(log.calls.length, 2)
})

test('the daily allowance, once Google says it is spent, stops searches until the next day', async () => {
  for (const reason of ['quotaExceeded', 'dailyLimitExceeded']) {
    await fs.rm(bridge, { recursive: true, force: true })
    const log = answers(googleError(reason))
    await assert.rejects(new YoutubeProvider('token').listPlaylists(), (error: Error) => {
      assert.equal(error instanceof QuotaError, true)
      assert.match(error.message, /daily request limit was reached/)
      return true
    })
    assert.equal(log.calls.length, 1)
    const quota = await readQuota()
    assert.equal(quota.used, quota.limit)
    const search = answers(status(200, { items: [] }))
    await assert.rejects(new YoutubeProvider('token').searchText('words'), QuotaError)
    assert.equal(search.calls.length, 0)
  }
  // The count belongs to a Pacific-time day. A count from another day is not today's.
  const file = path.join(bridge, 'quota.json')
  await fs.writeFile(file, JSON.stringify({ day: '2001-01-01', used: 10_000 }))
  assert.equal((await readQuota()).used, 0)
  assert.equal((await readQuota()).limit, 10_000)
  assert.match((await readQuota()).day, /^\d{4}-\d{2}-\d{2}$/)
})

test('requests are counted, and searches stop early enough to leave room for writes', async () => {
  await spendQuota(100)
  await spendQuota(1)
  assert.equal((await readQuota()).used, 101)
  process.env.YOUTUBE_DAILY_QUOTA = '2000'
  try {
    assert.equal((await readQuota()).limit, 2000)
    const provider = new YoutubeProvider('token')
    // 101 used, 500 kept for writes: thirteen searches of 100 fit under 1500.
    let log = answers(status(200, { items: [] }))
    for (let n = 0; n < 13; n++) await provider.searchText('words')
    assert.equal(log.calls.length, 13)
    assert.equal((await readQuota()).used, 1401)
    await assert.rejects(provider.searchText('words'), (error: Error) => {
      assert.equal(error instanceof QuotaError, true)
      assert.match(error.message, /daily search allowance is used up/)
      return true
    })
    assert.equal(log.calls.length, 13)
    // Reading and writing are not held back by the reserve.
    log = answers(status(200, { items: [] }))
    await provider.listPlaylists()
    await provider.add('playlist', track('video'))
    assert.equal(log.calls.length, 2)
    assert.equal((await readQuota()).used, 1401 + 1 + 50)
  } finally {
    delete process.env.YOUTUBE_DAILY_QUOTA
  }
})

// --- YouTube session -------------------------------------------------------------

test('a missing Google client is named, as signing in again does not help', async () => {
  await storage.saveCredentials({
    youtube: { accessToken: 'old', refreshToken: 'refresh', expiresAt: 1 },
  })
  const secret = process.env.GOOGLE_CLIENT_SECRET
  delete process.env.GOOGLE_CLIENT_SECRET
  try {
    const log = answers()
    await assert.rejects(
      providers.refreshYoutube(),
      /GOOGLE_CLIENT_SECRET is not set\. Set both in \.env, run docker compose up -d/,
    )
    assert.equal(log.calls.length, 0)
  } finally {
    process.env.GOOGLE_CLIENT_SECRET = secret
  }
})

test('a revoked sign-in says to reconnect, not to try again later', async () => {
  await storage.saveCredentials({
    youtube: { accessToken: 'old', refreshToken: 'refresh', expiresAt: 1 },
  })
  for (const code of [400, 401]) {
    const log = answers(status(code, { error: 'invalid_grant' }))
    await assert.rejects(
      providers.refreshYoutube(),
      /^Error: The YouTube Music session expired\. Disconnect and reconnect YouTube Music\.$/,
    )
    assert.equal(log.calls.length, 1)
  }
  // Another failure of the token service is not a lapsed sign-in.
  answers(status(503))
  await assert.rejects(providers.refreshYoutube(), /answered with an error \(503\)/)
  // A current session is returned without a request, unless a renewal is forced.
  await storage.saveCredentials({
    youtube: { accessToken: 'current', refreshToken: 'refresh', expiresAt: Date.now() + 3600_000 },
  })
  const log = answers(status(200, { access_token: 'renewed', expires_in: 3600 }))
  assert.equal((await providers.refreshYoutube()).accessToken, 'current')
  assert.equal(log.calls.length, 0)
  assert.equal((await providers.refreshYoutube(true)).accessToken, 'renewed')
  assert.equal((await storage.readCredentials()).youtube?.accessToken, 'renewed')
})

test('a session Google refuses mid-run is renewed once and the request sent again', async () => {
  const tokens: string[] = []
  let renewals = 0
  const refusing = (accept: string) => {
    globalThis.fetch = async (_input, init) => {
      const sent = String((init?.headers as Record<string, string>).Authorization)
      tokens.push(sent)
      return sent === `Bearer ${accept}`
        ? Response.json({ items: [] })
        : Response.json({}, { status: 401 })
    }
  }
  refusing('new')
  const provider = new YoutubeProvider('old', async () => {
    renewals++
    return 'new'
  })
  assert.deepEqual(await provider.listPlaylists(), [])
  assert.deepEqual(tokens, ['Bearer old', 'Bearer new'])
  // The new session is kept for the requests that follow.
  await provider.listPlaylists()
  assert.equal(renewals, 1)
  assert.equal(tokens[2], 'Bearer new')
  // Still refused after renewing: reported, not tried a third time.
  tokens.length = 0
  refusing('none')
  await assert.rejects(provider.listPlaylists(), /refused access/)
  assert.equal(tokens.length, 2)
  // Without a way to renew, the refusal is reported at once.
  tokens.length = 0
  await assert.rejects(new YoutubeProvider('old').listPlaylists(), /refused access/)
  assert.equal(tokens.length, 1)
})

test('a request refused for its sign-in is not counted against the allowance', async () => {
  globalThis.fetch = async (_input, init) =>
    String((init?.headers as Record<string, string>).Authorization) === 'Bearer new'
      ? Response.json({ items: [] })
      : Response.json({}, { status: 401 })
  await new YoutubeProvider('old', async () => 'new').listPlaylists()
  assert.equal((await readQuota()).used, 1)
  await assert.rejects(new YoutubeProvider('old').listPlaylists(), /refused access/)
  assert.equal((await readQuota()).used, 1)
})

// --- YouTube titles ---------------------------------------------------------------

test('a label upload’s description is read for title, artists, album and date', () => {
  const { parseArtTrack } = providers
  assert.deepEqual(
    parseArtTrack(
      'Provided to YouTube by Label\n\nSong · Artist · Guest\n\nFirst Album\n\n℗ 1984 Label\n\nReleased on: 1984-06-01\n',
    ),
    { title: 'Song', artist: 'Artist, Guest', album: 'First Album', releaseDate: '1984-06-01' },
  )
  // No release line: the year of the ℗ notice. No album block: none is invented.
  assert.deepEqual(parseArtTrack('Provided to YouTube by Label\n\nSong · Artist\n\n℗ 1975 Label'), {
    title: 'Song',
    artist: 'Artist',
    album: undefined,
    releaseDate: '1975',
  })
  assert.equal(parseArtTrack('Official video for Song.'), null)
  assert.equal(parseArtTrack('Provided to YouTube by Label\n\nNo artist line'), null)
  assert.equal(parseArtTrack(''), null)
})

test('a video title is split into artist and song only when the right part is a song', () => {
  const { youtubeTrack } = providers
  const read = (title: string, channel = 'Queen Official') => {
    const item = youtubeTrack({ id: 'v', snippet: { title, channelTitle: channel } })
    return [item.artist, item.title]
  }
  assert.deepEqual(read('Queen - Bohemian Rhapsody'), ['Queen', 'Bohemian Rhapsody'])
  assert.deepEqual(read('Oasis - Live Forever', 'Oasis'), ['Oasis', 'Live Forever'])
  assert.deepEqual(read('Queen – Under Pressure (Live)'), ['Queen', 'Under Pressure (Live)'])
  for (const title of [
    'Bohemian Rhapsody - Remastered 2011',
    'Bohemian Rhapsody - 2011 Remaster',
    'Bohemian Rhapsody - Live',
    'Bohemian Rhapsody - Live at Wembley',
    'Bohemian Rhapsody - Radio Edit',
    'Bohemian Rhapsody - Official Video',
    'Bohemian Rhapsody - Acoustic',
  ])
    assert.deepEqual(read(title), ['Queen Official', title])
  // The channel's own name on the left is always the artist.
  assert.deepEqual(read('Live - Live', 'Live'), ['Live', 'Live'])
  assert.deepEqual(read('Bohemian Rhapsody', 'Queen - Topic'), ['Queen', 'Bohemian Rhapsody'])
  assert.deepEqual(read('A-Punk', 'Vampire Weekend'), ['Vampire Weekend', 'A-Punk'])
})

test('YouTube search results are unescaped and filled in from the video details', async () => {
  const urls: string[] = []
  globalThis.fetch = async (input) => {
    const url = String(input)
    urls.push(url)
    if (url.includes('/search?'))
      return Response.json({
        items: [
          {
            id: { videoId: 'v1' },
            snippet: {
              title: 'Journey - Don&#39;t Stop Believin&#39; (Official Audio)',
              channelTitle: 'Journey',
            },
          },
          {
            id: { videoId: 'v2' },
            snippet: { title: 'Tom &amp; Jerry &quot;Theme&quot;', channelTitle: 'R&amp;B Hits' },
          },
          { id: {}, snippet: { title: 'A channel, not a video' } },
        ],
      })
    return Response.json({
      items: [
        { id: 'v1', contentDetails: { duration: 'PT4M10S' } },
        {
          id: 'v2',
          contentDetails: { duration: 'PT1H2M3S' },
          snippet: {
            description:
              'Provided to YouTube by Label\n\nTheme · Tom\n\nCartoons\n\nReleased on: 1960-01-01',
          },
        },
      ],
    })
  }
  const found = await new YoutubeProvider('token').searchText('journey')
  assert.deepEqual(found, [
    {
      id: 'v1',
      entryId: undefined,
      title: "Don't Stop Believin' (Official Audio)",
      artist: 'Journey',
      artwork: undefined,
      duration: 250,
    },
    {
      id: 'v2',
      entryId: undefined,
      title: 'Theme',
      artist: 'Tom',
      artwork: undefined,
      album: 'Cartoons',
      releaseDate: '1960-01-01',
      duration: 3723,
    },
  ])
  assert.match(urls[0], /\/search\?.*type=video.*maxResults=10.*q=journey/)
  assert.match(urls[1], /\/videos\?.*id=v1%2Cv2/)
  // One search (100) and one details request (1).
  assert.equal((await readQuota()).used, 101)
  assert.equal(providers.decodeEntities('&#x41;&#66; &lt;3 &unknown; &#0;'), 'AB <3 &unknown; &#0;')

  // The wider search is a second, costly request, so only made when asked for.
  urls.length = 0
  const wanted = track('s', 'Song (Live)', { artist: 'Artist' })
  await new YoutubeProvider('token').search(wanted)
  assert.equal(urls.filter((url) => url.includes('/search?')).length, 1)
  urls.length = 0
  await new YoutubeProvider('token').search(wanted, { deep: true, album: 'First' })
  const searches = urls.filter((url) => url.includes('/search?'))
  assert.equal(searches.length, 2)
  assert.match(decodeURIComponent(searches[1].replace(/\+/g, ' ')), /q=Artist Song First topic/)
  // The allowance ends between the two: what the first one found is kept.
  const { limit, used } = await readQuota()
  await spendQuota(limit - 650 - used)
  const kept = await new YoutubeProvider('token').search(wanted, { deep: true })
  assert.ok(kept.length)
  await assert.rejects(new YoutubeProvider('token').search(wanted, { deep: true }), /allowance/)
})

// --- Apple ----------------------------------------------------------------------

test('Apple search asks by recording code, then by words, then for the albums', async () => {
  const urls: string[] = []
  const song = (id: string, name: string, albumName: string) => ({
    id,
    attributes: { name, artistName: 'Artist', albumName },
  })
  let albumsFail = false
  globalThis.fetch = async (input) => {
    const url = decodeURIComponent(String(input))
    urls.push(url)
    if (url.includes('filter[isrc]=')) return Response.json({ data: [song('11', 'Song', 'First')] })
    if (url.includes('/search?'))
      return Response.json({
        results: {
          songs: { data: [song('11', 'Song', 'First'), song('22', 'Song', 'Summer Mix')] },
        },
      })
    if (albumsFail) return Response.json({}, { status: 500 })
    return Response.json({
      data: [
        song('11', 'Song', 'First'),
        {
          ...song('22', 'Song', 'Summer Mix'),
          relationships: { albums: { data: [{ id: 'al', attributes: { isCompilation: true } }] } },
        },
      ],
    })
  }
  const wanted = track('s', 'Song (Live)', { isrc: 'USAAA1111111' })
  let found = await apple().search(wanted, { album: 'First' })
  assert.deepEqual(
    found.map((item) => [item.id, item.album, item.compilation]),
    [
      ['11', 'First', undefined],
      ['22', 'Summer Mix', true],
    ],
  )
  assert.match(urls[0], /\/v1\/catalog\/us\/songs\?filter\[isrc\]=USAAA1111111$/)
  assert.deepEqual(
    urls.slice(1, 4).map((url) => url.split('term=')[1]),
    ['Song (Live) Artist', 'Song Artist', 'Song Artist First'],
  )
  assert.match(urls[4], /\/songs\?ids=11,22&include=albums$/)
  assert.equal(urls.length, 5)

  // No usable code and a plain title: one search by words.
  urls.length = 0
  await apple().search(track('s', 'Song', { isrc: 'not-a-code' }))
  assert.deepEqual(
    urls.map((url) => url.replace(/^.*\/v1\/catalog\/us\//, '').split('?')[0]),
    ['search', 'songs'],
  )

  // The album request failing costs the compilation mark, not the search.
  albumsFail = true
  found = await apple().searchText('song')
  assert.deepEqual(
    found.map((item) => [item.id, item.compilation]),
    [
      ['11', undefined],
      ['22', undefined],
    ],
  )
})

test('later pages of an Apple playlist are asked for with the catalog facts too', async () => {
  const urls: string[] = []
  const entry = (id: string, name: string) => ({
    id,
    attributes: { name, artistName: 'Artist' },
    relationships: {
      catalog: { data: [{ id: `c${id}`, attributes: { name, isrc: 'USAAA1111111' } }] },
    },
  })
  const pages = [
    { data: [entry('i.1', 'One')], next: '/v1/me/library/playlists/p.1/tracks?offset=100' },
    {
      data: [entry('i.2', 'Two')],
      next: '/v1/me/library/playlists/p.1/tracks?offset=200&include=catalog&limit=100',
    },
    { data: [entry('i.3', 'Three')] },
  ]
  globalThis.fetch = async (input) => {
    urls.push(String(input).replace('https://api.music.apple.com', ''))
    return Response.json(pages[urls.length - 1])
  }
  const tracks = await apple().tracks('p.1')
  assert.deepEqual(urls, [
    '/v1/me/library/playlists/p.1/tracks?limit=100&include=catalog',
    '/v1/me/library/playlists/p.1/tracks?offset=100&include=catalog&limit=100',
    // A link that already carries them is followed as given.
    '/v1/me/library/playlists/p.1/tracks?offset=200&include=catalog&limit=100',
  ])
  assert.deepEqual(
    tracks.map((item) => [item.id, item.entryId, item.isrc]),
    [
      ['ci.1', 'i.1', 'USAAA1111111'],
      ['ci.2', 'i.2', 'USAAA1111111'],
      ['ci.3', 'i.3', 'USAAA1111111'],
    ],
  )
  // A link to another host is still refused.
  globalThis.fetch = async () => Response.json({ data: [], next: 'https://elsewhere.example/v1/x' })
  await assert.rejects(apple().tracks('p.1'), /That Apple Music request is not allowed/)
})

// --- Input checks -----------------------------------------------------------------

test('a model reply that puts something else where a number belongs is dropped', async () => {
  const items: AiItem[] = [
    { track: track('a'), candidates: [track('c1'), track('c2')] },
    { track: track('b'), candidates: [track('c1'), track('c2')] },
    { track: track('c'), candidates: [track('c1'), track('c2')] },
  ]
  const reply = (results: unknown[]) => {
    globalThis.fetch = async () =>
      Response.json({ choices: [{ message: { content: JSON.stringify({ results }) } }] })
  }
  reply([
    { n: true, ok: false, confidence: 0.9 },
    { n: [2], ok: false, confidence: 0.9 },
    { n: 3, ok: false, confidence: true },
  ])
  assert.deepEqual(await ai.verifyTracks(items, model), [undefined, undefined, undefined])
  reply([
    { n: 1, ok: false, confidence: 0.9, pick: [2], originalYear: [1984] },
    { n: '2', ok: false, confidence: '0.9', pick: 2, originalYear: '1984' },
    { n: 3, ok: true, confidence: 0.9, pick: true, originalYear: true },
  ])
  const results = await ai.verifyTracks(items, model)
  assert.deepEqual(
    results.map((result) => [result?.status, result?.pick, result?.originalYear]),
    [
      ['suspect', undefined, undefined],
      ['suspect', 1, 1984],
      ['verified', undefined, undefined],
    ],
  )
})

test('a year in the rules is a number or its text, nothing else', () => {
  assert.equal(cleanRules({ yearFrom: 1990 }).yearFrom, 1990)
  assert.equal(cleanRules({ yearFrom: '1990' }).yearFrom, 1990)
  assert.equal(cleanRules({ yearFrom: '' }).yearFrom, undefined)
  for (const value of [[1990], true, { year: 1990 }, 'ninety', 1990.5])
    assert.throws(() => cleanRules({ yearFrom: value }), /Enter a year between 1880 and 2200/)
})

test('a request body that is not a JSON object is refused, not thrown on', () => {
  assert.deepEqual(parseAction('{"action":"preview","id":"p"}'), { action: 'preview', id: 'p' })
  for (const raw of ['', '{', 'not json', 'null', '[]', '"text"', '7'])
    assert.equal(parseAction(raw), null, raw)
})

test('additions are applied when the removals have to be made by hand', async () => {
  const { saveState, readState } = await import('../lib/bridge/storage.ts')
  const engine = await import('../lib/bridge/engine.ts')
  const item = (id: string) => ({ id, title: `Song ${id}`, artist: 'Artist', isrc: `ISRC${id}` })
  const added: string[] = []
  const side = (tracks: ReturnType<typeof item>[], canRemove: boolean) => ({
    id: 'apple' as const,
    name: 'Service',
    canRemove,
    freeSearch: true,
    playlists: async () => [],
    tracks: async () => tracks,
    search: async (track: { id: string }) => [{ ...item(track.id), id: `found-${track.id}` }],
    searchText: async () => [],
    add: async (_playlist: string, track: { id: string }) => void added.push(track.id),
    remove: async () => {
      throw new Error('This service cannot remove tracks.')
    },
    replace: async () => {},
  })
  const sync = {
    id: 'by-hand',
    name: 'By hand',
    source: 'youtube' as const,
    sourceId: 's',
    sourceName: 'S',
    destinationId: 'd',
    destinationName: 'D',
    mode: 'mirror' as const,
    enabled: true,
    interval: 60,
    createdAt: new Date().toISOString(),
  }
  await saveState({ pairs: [sync], plans: [], events: [] })
  const source = side([item('new')], true)
  const destination = side([item('old')], false)
  const factory = async (id: string) => (id === 'youtube' ? source : destination)
  const plan = await engine.previewPair(sync.id, factory as never)
  assert.ok(plan.blocked)
  assert.equal(plan.additions.length, 1)
  assert.equal(plan.removals.length, 1)
  const result = await engine.applyPlan(plan.id, factory as never)
  assert.equal(result.added, 1)
  assert.equal(result.removed, 0)
  assert.equal(added.length, 1)
  const left = (await readState()).plans.find((p) => p.pairId === sync.id)
  assert.equal(left?.removals.length, 1)
})

// --- Round 3 ---------------------------------------------------------------------

test('an automatic run that applies nothing says what waits, once for the same changes', async () => {
  // Additions only: no removal waits, and two tracks have no certain recording.
  await save({ auto: 'additions' })
  const source = new Fake([track('a', 'Alpha'), track('b', 'Beta'), track('c', 'Gamma')])
  const destination = new Fake(
    [track('ya', 'Alpha', { entryId: 'e1' })],
    [
      track('yb1', 'Beta', { album: 'One' }),
      track('yb2', 'Beta', { album: 'Two' }),
      track('yc1', 'Gamma', { album: 'One' }),
      track('yc2', 'Gamma', { album: 'Two' }),
    ],
  )
  const factory = factoryFor(source, destination)
  await engine.runScheduled(pair.id, factory)
  await engine.runScheduled(pair.id, factory)
  let state = await readState()
  assert.deepEqual(
    state.events.map((event) => event.message),
    ['Nothing applied: 2 to decide.'],
  )
  assert.equal(state.events[0].status, 'success')
  assert.deepEqual(destination.added, [])
  // The source changes, so other changes wait: this is said again.
  source.records.pop()
  await engine.runScheduled(pair.id, factory)
  state = await readState()
  assert.equal(state.events[0].message, 'Nothing applied: 1 to decide.')
  assert.equal(state.events.length, 2)
  // A pair with nothing waiting writes no such line.
  await fs.rm(bridge, { recursive: true, force: true })
  await save({ auto: 'all' })
  await engine.runScheduled(
    pair.id,
    factoryFor(
      new Fake([track('a', 'Alpha')]),
      new Fake([track('ya', 'Alpha', { entryId: 'e1' })]),
    ),
  )
  assert.deepEqual((await readState()).events, [])
})

test('a playlist that is suddenly empty gets nothing by itself', async () => {
  await save({ auto: 'additions' })
  const songs = ['Alpha', 'Beta', 'Gamma']
  const source = new Fake(songs.map((name) => track(name, name)))
  const all = songs.map((name) => track(`y${name}`, name, { entryId: `e${name}` }))
  const destination = new Fake([], all)
  const factory = factoryFor(source, destination)
  // Empty from the start: this is what a new playlist looks like.
  await engine.runScheduled(pair.id, factory)
  assert.equal(destination.records.length, 3)
  // Read as empty, again and again: nothing is added.
  destination.records = []
  for (let run = 0; run < 3; run++) await engine.runScheduled(pair.id, factory)
  assert.equal(destination.records.length, 0)
  let state = await readState()
  assert.equal(state.plans[0].emptied, true)
  assert.equal(
    state.events.filter((event) => event.message.startsWith('Nothing applied')).length,
    1,
  )
  assert.equal(
    state.events[0].message,
    'Nothing applied: 3 ready for you to apply, because the playlist had tracks at an earlier check and is empty now.',
  )
  // A person can, and after that it goes on by itself.
  await engine.applyPlan(state.plans[0].id, factory)
  assert.equal(destination.records.length, 3)
  assert.equal((await readMemory(pair.id)).before, undefined)
  destination.records.pop()
  await engine.runScheduled(pair.id, factory)
  state = await readState()
  assert.equal(state.plans[0].emptied, undefined)
  assert.equal(destination.records.length, 3)
})

test('one reading of an empty playlist does not undo what was decided', async () => {
  await save({ auto: 'additions' })
  const source = new Fake([track('a', 'Alpha'), track('b', 'Alpha by another name')])
  const entries = [
    track('ya', 'Alpha', { entryId: 'e1' }),
    track('old', 'Old recording', { entryId: 'e2' }),
    track('new', 'New recording', { entryId: 'e3' }),
  ]
  const destination = new Fake(entries, [track('yb', 'Alpha by another name')])
  const factory = factoryFor(source, destination)
  // "Use the one that is there", and a replaced entry that waits to be removed by hand.
  const replaced = { side: 'destination' as const, entryId: 'e2', id: 'old', by: 'new' }
  await saveMemory(pair.id, {
    source: source.records,
    destination: entries,
    links: { a: 'ya', b: 'ya' },
    verdicts: {},
    shared: ['b'],
    replaced: [replaced],
  })
  destination.records = []
  await engine.runScheduled(pair.id, factory)
  await engine.runScheduled(pair.id, factory)
  destination.records = entries
  await engine.runScheduled(pair.id, factory)
  assert.deepEqual(destination.added, [])
  const memory = await readMemory(pair.id)
  assert.deepEqual(memory.shared, ['b'])
  assert.deepEqual(memory.replaced, [replaced])
  assert.equal(memory.before, undefined)
})

test('a playlist that reads as empty right after an apply is not filled again', async () => {
  const names = ['Alpha', 'Beta', 'Gamma', 'Delta']
  const all = names.map((name) => track(`y${name}`, name))
  // With tracks before, and new: also when the reading after the apply fails, or an addition does.
  for (const start of [3, 0])
    for (const how of ['empty', 'no answer', 'stopped']) {
      await fs.rm(bridge, { recursive: true, force: true })
      await save({ auto: 'additions' })
      const destination = new Fake(
        all.slice(0, start).map((item) => ({ ...item, entryId: `e${item.id}` })),
        all,
      )
      const factory = factoryFor(new Fake(names.map((name) => track(name, name))), destination)
      const read = destination.tracks.bind(destination)
      const add = destination.add.bind(destination)
      let wrote = 0
      let failed = false
      destination.add = async (id, target) => {
        if (how === 'stopped' && wrote === 1 && !failed) {
          failed = true
          throw new Error('The service stopped answering.')
        }
        await add(id, target)
        wrote++
      }
      destination.tracks = async () => {
        if (!wrote) return read()
        if (how === 'no answer' && !failed) {
          failed = true
          throw new Error('The service stopped answering.')
        }
        return []
      }
      for (let run = 0; run < 4; run++) await engine.runScheduled(pair.id, factory).catch(() => {})
      const expected = how === 'stopped' ? Math.min(4 - start, 1) : 4 - start
      assert.equal(destination.added.length, expected, `${start} ${how}`)
    }
})

test('a playlist that a person emptied by an apply is an empty one', async () => {
  await save({ mode: 'mirror', auto: 'all' })
  const source = new Fake([])
  const destination = new Fake([track('ya', 'Alpha', { entryId: 'e1' })], [track('yb', 'Beta')])
  const factory = factoryFor(source, destination)
  await engine.applyPlan((await engine.previewPair(pair.id, factory)).id, factory)
  assert.equal(destination.records.length, 0)
  source.records = [track('b', 'Beta')]
  await engine.runScheduled(pair.id, factory)
  assert.deepEqual(
    destination.records.map((item) => item.id),
    ['yb'],
  )
})

test('one empty reading of the leading playlist does not undo a replacement', async () => {
  for (const mode of ['add', 'mirror'] as const) {
    await fs.rm(bridge, { recursive: true, force: true })
    await save({ source: 'apple', mode, auto: mode === 'add' ? 'additions' : 'all' })
    // Apple cannot remove, so the old entry waits beside the new recording.
    const entries = [
      track('a', 'Alpha', { entryId: 's1' }),
      track('old', 'Beta (Karaoke)', { entryId: 's2' }),
      track('new', 'Beta', { entryId: 's3' }),
    ]
    const source = new Fake(entries)
    const destination = new Fake(
      [track('ya', 'Alpha', { entryId: 'e1' }), track('yb', 'Beta', { entryId: 'e2' })],
      [track('yb', 'Beta')],
    )
    await saveMemory(pair.id, {
      source: entries,
      destination: destination.records,
      links: { a: 'ya', old: 'yb', new: 'yb' },
      verdicts: {},
      replaced: [
        { side: 'source', entryId: 's2', id: 'old', by: 'new', at: '2026-01-01T00:00:00Z' },
      ],
    })
    const factory = factoryFor(source, destination)
    source.records = []
    await engine.runScheduled(pair.id, factory)
    await engine.runScheduled(pair.id, factory)
    assert.equal((await readState()).plans[0].sourceEmptied, true)
    source.records = entries
    await engine.runScheduled(pair.id, factory)
    assert.deepEqual([destination.added, destination.removed], [[], []], mode)
    assert.equal((await readMemory(pair.id)).replaced?.length, 1)
    assert.deepEqual((await readState()).plans[0].issues, [])
    assert.equal((await readState()).plans[0].sourceEmptied, undefined)
  }
})

test('a withdrawn entry keeps its name over an empty reading', async () => {
  for (const side of ['source', 'destination'] as const) {
    await fs.rm(bridge, { recursive: true, force: true })
    await save({ auto: 'additions' })
    const names = ['Alpha', 'Beta', 'Gamma']
    const source = new Fake(names.map((name) => track(name, name, { entryId: `s${name}` })))
    const destination = new Fake(
      names.map((name) => track(`y${name}`, name, { entryId: `e${name}` })),
      [track('other', 'Beta')],
    )
    const factory = factoryFor(source, destination)
    await engine.runScheduled(pair.id, factory)
    const one = side === 'source' ? source : destination
    one.records[1] = {
      id: 'dead',
      entryId: one.records[1].entryId,
      title: 'Unavailable track',
      artist: '',
      unavailable: true,
    }
    await engine.runScheduled(pair.id, factory)
    const { records } = one
    one.records = []
    await engine.runScheduled(pair.id, factory)
    await engine.runScheduled(pair.id, factory)
    one.records = records
    await engine.runScheduled(pair.id, factory)
    assert.deepEqual(destination.added, [], side)
    assert.deepEqual(
      (await readState()).plans[0].issues?.map((issue) => [issue.side, issue.was?.title]),
      [[side, 'Beta']],
    )
  }
})

/** Beta is waiting, a person finds "live" by its name and chooses it. */
async function chosenByName(auto?: 'additions') {
  await fs.rm(bridge, { recursive: true, force: true })
  await save({ auto })
  const source = new Fake([
    track('a', 'Alpha', { entryId: 's1' }),
    track('b', 'Beta', { entryId: 's2' }),
  ])
  const destination = new Fake(
    [track('ya', 'Alpha', { entryId: 'e1' })],
    [track('ya', 'Alpha'), track('yb', 'Beta')],
  )
  destination.searchText = async () => [track('live', 'Beta (Special Take)')]
  const factory = factoryFor(source, destination)
  const first = await engine.previewPair(pair.id, factory)
  const found = await engine.searchMatch(first.id, 'b', undefined, 'special', factory)
  const plan = await engine.resolveMatch(found.id, 'b', 'live')
  return { source, destination, factory, plan }
}
const held = (service: Fake) => service.records.map((item) => item.id)

test('a recording a person chose is not swapped for the first search result', async () => {
  // The playlist is emptied, or loses that entry only, after it was added.
  for (const how of ['emptied', 'one gone', 'no searches left', 'none left before']) {
    const { source, destination, factory, plan } = await chosenByName('additions')
    await engine.applyPlan(plan.id, factory)
    assert.deepEqual(held(destination), ['ya', 'live'])
    // In sync again: nothing waits, so no search is kept.
    await engine.runScheduled(pair.id, factory)
    if (how === 'emptied') {
      destination.records = []
      await engine.applyPlan((await engine.previewPair(pair.id, factory)).id, factory)
    } else {
      if (how !== 'one gone') {
        destination.search = async () => {
          throw new QuotaError('The daily request limit was reached.')
        }
        // Known already when the chosen one is reached.
        if (how.endsWith('before')) source.records.splice(1, 0, track('c', 'Gamma'))
      }
      destination.records.pop()
      await engine.runScheduled(pair.id, factory)
    }
    assert.deepEqual(held(destination), ['ya', 'live'], how)
  }
  // It still waits when the leading playlist reads as empty, or when the search is too old.
  for (const how of ['misread', 'old']) {
    const { source, destination, factory } = await chosenByName('additions')
    if (how === 'misread') {
      const { records } = source
      source.records = []
      await engine.runScheduled(pair.id, factory)
      assert.ok((await readMemory(pair.id)).searches?.b, 'the search is kept')
      source.records = records
    } else {
      const memory = await readMemory(pair.id)
      memory.searches!.b.at = new Date(Date.now() - 8 * 86_400_000).toISOString()
      await saveMemory(pair.id, memory)
    }
    await engine.runScheduled(pair.id, factory)
    assert.deepEqual(held(destination), ['ya', 'live'], how)
  }
})

test('a chosen recording counts only while it can be used and is the latest choice', async () => {
  const { source, destination, factory, plan } = await chosenByName()
  await engine.applyPlan(plan.id, factory)
  await engine.previewPair(pair.id, factory)
  // Its entry was withdrawn: a further copy gets what the search finds.
  destination.records[1] = { ...destination.records[1], unavailable: true }
  source.records.push(track('b', 'Beta', { entryId: 's3' }))
  const next = await engine.previewPair(pair.id, factory)
  assert.deepEqual(
    next.additions.map((match) => match.target?.id),
    ['yb'],
  )
  // The entry is replaced with another recording: that one is the choice now.
  source.records.pop()
  const again = await engine.previewPair(pair.id, factory)
  const issue = again.issues!.find((item) => item.kind === 'unavailable')!
  destination.searchText = async () => [track('other', 'Beta (Other Take)')]
  const searched = await engine.findReplacements(again.id, issue.id, factory, 'other')
  await engine.repairIssue(searched.id, issue.id, 'other', factory)
  assert.equal((await readMemory(pair.id)).picked?.b.id, 'other')
  destination.records = [track('ya', 'Alpha', { entryId: 'e1' })]
  const memory = await readMemory(pair.id)
  delete memory.replaced
  await saveMemory(pair.id, memory)
  const last = await engine.previewPair(pair.id, factory)
  assert.deepEqual(
    last.additions.map((match) => match.target?.id),
    ['other'],
  )
})

/** A service that answers "not found" for the recordings in `gone`. */
function withoutRecordings(service: Fake, gone: string[]) {
  const tried: string[] = []
  const add = service.add.bind(service)
  service.add = async (id, target, position) => {
    tried.push(target.id)
    if (gone.includes(target.id))
      throw new ServiceError('YouTube Music could not find that playlist or track.', 404)
    await add(id, target, position)
  }
  return tried
}

test('a recording the service no longer has does not hold up the other tracks', async () => {
  await save({ mode: 'mirror' })
  const names = ['Alpha', 'Beta', 'Beta', 'Gamma']
  const source = new Fake(names.map((name, at) => track(name, name, { entryId: `s${at}` })))
  const destination = new Fake(
    [track('old', 'Old song', { entryId: 'e1' })],
    [track('yAlpha', 'Alpha'), track('yBeta', 'Beta'), track('yGamma', 'Gamma')],
  )
  const tried = withoutRecordings(destination, ['yBeta'])
  const factory = factoryFor(source, destination)
  const first = await engine.previewPair(pair.id, factory)
  await engine.resolveMatch(first.id, 'Beta', 'yBeta')
  const { plans } = await readState()
  const result = await engine.applyPlan(plans[0].id, factory)
  assert.deepEqual(tried, ['yAlpha', 'yBeta', 'yGamma'])
  assert.deepEqual([result.added, result.removed, result.left], [2, 0, 3])
  assert.match(result.missed!, /^“Beta” was not added, because YouTube Music no longer has/)
  const state = await readState()
  const [plan] = state.plans
  assert.equal(plan.state, 'pending')
  assert.deepEqual(
    plan.additions.map((match) => [match.target, match.candidates.length, match.reason]),
    Array(2).fill([undefined, 0, 'YouTube Music no longer has the recording “Beta”']),
  )
  const { waitingNote } = await import('../lib/entries.ts')
  const row = (extra: Partial<Match>) => waitingNote({ ...plan.additions[0], ...extra })
  assert.equal(
    row({}),
    'YouTube Music no longer has the recording “Beta”. Select Search to look for another, or Never add.',
  )
  assert.equal(
    row({ candidates: [track('x')] }),
    'YouTube Music no longer has the recording “Beta”. Choose another.',
  )
  // Nothing is removed while a track waits, and the reason is given.
  assert.equal(plan.removals.length, 1)
  assert.equal(
    state.events[0].message,
    `Added 2 tracks. ${result.missed} 1 removal waits until every track to add is decided, because a track to remove may be the recording one of them needs. 2 to decide.`,
  )
  assert.equal(state.pairs[0].error, undefined)
  const memory = await readMemory(pair.id)
  assert.deepEqual([memory.picked, memory.links.Beta], [undefined, undefined])
  // The next check does not propose it again.
  const next = await engine.previewPair(pair.id, factory)
  assert.deepEqual(
    next.additions.map((match) => match.target),
    [undefined, undefined],
  )
})

test('a replacement the service no longer has is not offered again', async () => {
  await save()
  const flagged = track('yb', 'Beta (Karaoke)', { entryId: 'e2' })
  const destination = new Fake(
    [flagged],
    [track('gone', 'Beta', { album: 'One' }), track('good', 'Beta', { album: 'Two' })],
  )
  destination.search = async () => destination.catalog
  const tried = withoutRecordings(destination, ['gone'])
  const factory = factoryFor(new Fake([track('b', 'Beta')]), destination)
  await saveMemory(pair.id, {
    source: [],
    destination: [],
    links: { b: 'yb' },
    verdicts: {},
  })
  const first = await engine.previewPair(pair.id, factory)
  const id = first.issues![0].id
  const plan = await engine.findReplacements(first.id, id, factory)
  assert.equal(plan.issues![0].suggestedId, 'gone')
  await assert.rejects(
    engine.repairIssue(plan.id, id, 'gone', factory),
    /^Error: Could not replace “Beta \(Karaoke\)”\. YouTube Music no longer has that recording, so the playlist was not changed\. Choose another recording/,
  )
  assert.deepEqual(destination.records, [flagged])
  const left = (plan?: Plan) => [
    plan?.issues?.[0].suggestedId,
    plan?.issues?.[0].candidates.map((item) => item.id),
  ]
  const now = (await readState()).plans[0]
  assert.deepEqual(left(now), ['good', ['good']])
  assert.notEqual(now.id, plan.id)
  const next = await engine.previewPair(pair.id, factory)
  assert.deepEqual(left(next), ['good', ['good']])
  await engine.repairIssue(next.id, next.issues![0].id, 'good', factory)
  assert.deepEqual([held(destination).includes('good'), tried], [true, ['gone', 'good']])
})

test('the tracks an apply left out are named as a list', async () => {
  for (const [names, said] of [
    [['Alpha', 'Beta'], '“Alpha” and “Beta” were'],
    [['Alpha', 'Beta', 'Gamma'], '“Alpha”, “Beta” and “Gamma” were'],
    [['Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon'], '“Alpha”, “Beta”, “Gamma” and 2 more were'],
  ] as const) {
    await save()
    await saveMemory(pair.id, { source: [], destination: [], links: {}, verdicts: {} })
    const found = names.map((name) => track(`y${name}`, name))
    const destination = new Fake([], found)
    withoutRecordings(
      destination,
      found.map((item) => item.id),
    )
    const factory = factoryFor(new Fake(names.map((name) => track(name, name))), destination)
    const plan = await engine.previewPair(pair.id, factory)
    const result = await engine.applyPlan(plan.id, factory)
    assert.equal(
      result.missed,
      `${said} not added, because YouTube Music no longer has the recordings chosen for them.`,
    )
  }
})

test('a search that found nothing is remembered until something changes', async () => {
  await save()
  const source = new Fake([
    track('b', 'Beta', { entryId: 's1' }),
    track('b', 'Beta', { entryId: 's2' }),
  ])
  const destination = new Fake([])
  const factory = factoryFor(source, destination)
  const flags = (plan: Plan) => plan.additions.map((match) => match.searched)
  const first = await engine.previewPair(pair.id, factory)
  // The search the check made by itself does not count.
  assert.deepEqual(flags(first), [undefined, undefined])
  const plan = await engine.searchMatch(first.id, 'b', undefined, undefined, factory)
  assert.deepEqual(flags(plan), [true, true])
  const next = await engine.previewPair(pair.id, factory)
  assert.deepEqual(flags(next), [true, true])
  // One that finds something ends it, and so does a recording that is withdrawn.
  destination.catalog = [track('yb', 'Beta')]
  const found = await engine.searchMatch(next.id, 'b', undefined, undefined, factory)
  assert.deepEqual(flags(found), [undefined, undefined])
  withoutRecordings(destination, ['yb'])
  await engine.applyPlan(found.id, factory)
  assert.deepEqual(flags((await readState()).plans[0]), [undefined, undefined])
  assert.deepEqual(flags(await engine.previewPair(pair.id, factory)), [undefined, undefined])
})

test('a withdrawn replacement is not offered for the other tracks either', async () => {
  await save()
  const destination = new Fake(
    ['e1', 'e2'].map((entryId) => track('yb', 'Beta (Karaoke)', { entryId })),
    [track('gone', 'Beta', { album: 'One' }), track('good', 'Beta', { album: 'Two' })],
  )
  destination.search = async () => destination.catalog
  withoutRecordings(destination, ['gone'])
  const source = new Fake(['s1', 's2'].map((entryId) => track('b', 'Beta', { entryId })))
  const factory = factoryFor(source, destination)
  await saveMemory(pair.id, { source: [], destination: [], links: { b: 'yb' }, verdicts: {} })
  const first = await engine.previewPair(pair.id, factory)
  await engine.findReplacements(first.id, first.issues![0].id, factory)
  const plan = await engine.previewPair(pair.id, factory)
  const listed = (plan: Plan) => plan.issues?.map((item) => item.candidates.map(({ id }) => id))
  assert.deepEqual(listed(plan), Array(2).fill(['gone', 'good']))
  await assert.rejects(engine.repairIssue(plan.id, plan.issues![0].id, 'gone', factory))
  const [now] = (await readState()).plans
  assert.deepEqual(listed(now), Array(2).fill(['good']))
  assert.deepEqual(
    now.issues?.map((item) => item.suggestedId),
    ['good', 'good'],
  )
})

test('only recordings that pass as the track are said to fit', async () => {
  const { waitingNote } = await import('../lib/entries.ts')
  await save()
  const other = track('x', 'Midnight City', { artist: 'M83' })
  const another = track('y', 'Midnight Train', { artist: 'Journey' })
  const twin = (id: string) => track(id, 'Midnight Ferry', { album: id })
  const destination = new Fake([], [other, another])
  destination.search = async () => destination.catalog
  const factory = factoryFor(new Fake([track('m', 'Midnight Ferry')]), destination)
  const said = (plan: Plan) => waitingNote(plan.additions[0]).split('.')[0]
  const first = await engine.previewPair(pair.id, factory)
  assert.equal(first.additions[0].candidates.length, 2)
  assert.equal(said(first), 'No clear match was found')
  // A search by words that brings the track in several releases.
  destination.searchText = async () => [twin('One'), twin('Two')]
  const plan = await engine.searchMatch(first.id, 'm', undefined, 'midnight ferry', factory)
  assert.deepEqual([plan.additions[0].target, said(plan)], [undefined, 'Several recordings fit'])
  destination.searchText = async () => []
  destination.catalog = [other, another, twin('One'), twin('Two')]
  assert.equal(said(await engine.previewPair(pair.id, factory)), 'Several recordings fit')
})

test('a withdrawn replacement that was the only one leads to Search', async () => {
  await save()
  const flagged = track('yb', 'Beta (Karaoke)', { entryId: 'e2' })
  const destination = new Fake([flagged], [track('gone', 'Beta')])
  destination.search = async () => destination.catalog
  withoutRecordings(destination, ['gone'])
  const factory = factoryFor(new Fake([track('b', 'Beta')]), destination)
  await saveMemory(pair.id, { source: [], destination: [], links: { b: 'yb' }, verdicts: {} })
  const first = await engine.previewPair(pair.id, factory)
  const id = first.issues![0].id
  const plan = await engine.findReplacements(first.id, id, factory)
  await assert.rejects(
    engine.repairIssue(plan.id, id, 'gone', factory),
    /no longer has that recording, so the playlist was not changed\.$/,
  )
})

test('a withdrawn recording leaves every list of that service', async () => {
  for (const by of ['apply', 'replacement']) {
    await save({ auto: 'additions' })
    await storage.removeMemory(pair.id)
    const gone = track('gone', 'Alpha', { album: 'One', isrc: 'AAAAAAAAAAA1' })
    const good = track('good', 'Alpha', { album: 'Two', isrc: 'BBBBBBBBBBB1' })
    const destination = new Fake([track('live', 'Alpha (Live)', { entryId: 'e1' })], [gone, good])
    destination.search = async () => destination.catalog
    withoutRecordings(destination, ['gone'])
    const source = new Fake([
      track('a', 'Alpha', { entryId: 's1', isrc: 'AAAAAAAAAAA1' }),
      track('b', 'Alpha', { entryId: 's2' }),
    ])
    const factory = factoryFor(source, destination)
    const lists = (plan: Plan) => [
      plan.issues?.map((item) => [item.suggestedId, item.candidates.map(({ id }) => id)]),
      plan.additions.map((match) => [match.target?.id, match.candidates.map(({ id }) => id)]),
    ]
    const first = await engine.previewPair(pair.id, factory)
    const id = first.issues![0].id
    let plan = await engine.findReplacements(first.id, id, factory)
    plan = await engine.resolveMatch(plan.id, 'a', 'gone')
    assert.equal(plan.issues![0].candidates.length, 2)
    if (by === 'apply') await engine.applyPlan(plan.id, factory, { auto: true })
    else await assert.rejects(engine.repairIssue(plan.id, id, 'gone', factory))
    const [now] = (await readState()).plans
    const want = [[['good', ['good']]], Array(2).fill([undefined, ['good']])]
    assert.deepEqual(lists(now), want, by)
    assert.match(now.additions[0].reason!, /no longer has the recording “Alpha”/)
    const memory = await readMemory(pair.id)
    assert.doesNotMatch(JSON.stringify([memory.searches, memory.links, memory.picked]), /"gone"/)
  }
})

test('a withdrawn recording is forgotten also when a later add fails', async () => {
  await save()
  await storage.removeMemory(pair.id)
  const destination = new Fake([], [track('yAlpha', 'Alpha'), track('yBeta', 'Beta')])
  withoutRecordings(destination, ['yAlpha'])
  const add = destination.add.bind(destination)
  destination.add = async (id, target, position) => {
    if (target.id === 'yBeta') throw new ServiceError('YouTube Music is having problems.', 500)
    await add(id, target, position)
  }
  const factory = factoryFor(new Fake([track('a', 'Alpha'), track('b', 'Beta')]), destination)
  const plan = await engine.previewPair(pair.id, factory)
  await assert.rejects(
    engine.applyPlan(plan.id, factory),
    /^Error: “Alpha” was not added, because .* Stopped at the next change\. YouTube Music is having problems\./,
  )
  const next = await engine.previewPair(pair.id, factory)
  assert.deepEqual(
    next.additions.map((match) => match.target?.id),
    [undefined, 'yBeta'],
  )
})

test('a recording withdrawn from the leading service says nothing about the other', async () => {
  await save()
  await storage.removeMemory(pair.id)
  const same = [track('gone', 'Alpha', { album: 'One' }), track('good', 'Alpha', { album: 'Two' })]
  const source = new Fake([
    track('live', 'Alpha (Live)', { entryId: 's1' }),
    track('b', 'Alpha', { entryId: 's2' }),
  ])
  source.search = async () => same
  const destination = new Fake([track('n', 'Other', { entryId: 'e1' })])
  destination.search = async () => same
  withoutRecordings(source, ['gone'])
  const factory = factoryFor(source, destination)
  const first = await engine.previewPair(pair.id, factory)
  const id = first.issues!.find((item) => item.side === 'source')!.id
  const plan = await engine.findReplacements(first.id, id, factory)
  const before = plan.additions.map((match) => match.candidates.length)
  await assert.rejects(engine.repairIssue(plan.id, id, 'gone', factory), /no longer has that/)
  const [now] = (await readState()).plans
  assert.deepEqual(
    now.additions.map((match) => match.candidates.length),
    before,
  )
  assert.equal(now.issues!.find((item) => item.side === 'source')!.candidates.length, 1)
})

test('a playlist deleted before a replacement keeps its candidates', async () => {
  await save()
  const flagged = track('yb', 'Beta (Karaoke)', { entryId: 'e2' })
  const destination = new Fake([flagged], [track('good', 'Beta')])
  destination.search = async () => destination.catalog
  const factory = factoryFor(new Fake([track('b', 'Beta')]), destination)
  await saveMemory(pair.id, { source: [], destination: [], links: { b: 'yb' }, verdicts: {} })
  const first = await engine.previewPair(pair.id, factory)
  const id = first.issues![0].id
  const plan = await engine.findReplacements(first.id, id, factory)
  const lost = new ServiceError('YouTube Music could not find that playlist or track.', 404)
  destination.add = async () => {
    destination.tracks = async () => Promise.reject(lost)
    throw lost
  }
  await assert.rejects(
    engine.repairIssue(plan.id, id, 'good', factory),
    /could not find that playlist or track/,
  )
  const now = (await readState()).plans[0]
  assert.deepEqual([now.id, now.issues![0].candidates.length], [plan.id, 1])
})

test('any other failure still stops an apply', async () => {
  await save()
  const destination = new Fake([], [track('yAlpha', 'Alpha'), track('yBeta', 'Beta')])
  const factory = factoryFor(new Fake([track('a', 'Alpha'), track('b', 'Beta')]), destination)
  let tried = 0
  destination.add = async () => {
    tried++
    throw new ServiceError('YouTube Music refused access.', 403)
  }
  const plan = await engine.previewPair(pair.id, factory)
  await assert.rejects(engine.applyPlan(plan.id, factory), /^Error: Stopped at the first change/)
  assert.equal(tried, 1)
})

test('a playlist deleted during an apply is not read as withdrawn recordings', async () => {
  const names = ['Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon', 'Zeta']
  const found = names.map((name) => track(`y${name}`, name))
  const lost = new ServiceError('YouTube Music could not find that playlist or track.', 404)
  /** `gone` recordings are not found; the playlist is deleted at the add numbered `at`. */
  const run = async (gone: string[], at: number) => {
    await save()
    await saveMemory(pair.id, { source: [], destination: [], links: {}, verdicts: {} })
    const destination = new Fake([], found)
    const tried = withoutRecordings(destination, gone)
    const add = destination.add.bind(destination)
    const tracks = destination.tracks.bind(destination)
    let reads = 0
    destination.tracks = async () => {
      reads++
      if (tried.length >= at) throw lost
      return tracks()
    }
    destination.add = async (id, target, position) => {
      if (tried.length + 1 >= at) {
        tried.push(target.id)
        throw lost
      }
      await add(id, target, position)
    }
    const factory = factoryFor(new Fake(names.map((name) => track(name, name))), destination)
    const plan = await engine.previewPair(pair.id, factory)
    reads = 0
    const result = await engine.applyPlan(plan.id, factory).catch((error: Error) => error.message)
    return { result, tried: tried.length, reads }
  }
  // Deleted at the third add: nothing more is tried, and no recording is dropped.
  const deleted = await run([], 3)
  assert.match(
    String(deleted.result),
    /^Added 2 tracks, then stopped\..*could not find that playlist/,
  )
  assert.equal(deleted.tried, 3)
  const memory = await readMemory(pair.id)
  assert.equal(memory.searches?.Gamma?.candidates.length, 1)
  // Also after a recording that really is withdrawn.
  assert.equal((await run(['yAlpha'], 4)).tried, 4)
  // Several withdrawn in a row cost one reading: before, for them, and after.
  const missed = await run(['yBeta', 'yGamma', 'yDelta'], 99)
  assert.deepEqual([missed.tried, missed.reads], [6, 3])
})

test('a chosen recording that was withdrawn does not block a sync', async () => {
  for (const how of ['shown as withdrawn', 'gone without a reading']) {
    const { source, destination, factory, plan } = await chosenByName('additions')
    await engine.applyPlan(plan.id, factory)
    await engine.runScheduled(pair.id, factory)
    const tried = withoutRecordings(destination, ['live'])
    if (how === 'shown as withdrawn') {
      destination.records[1] = { ...destination.records[1], unavailable: true }
      await engine.runScheduled(pair.id, factory)
      assert.equal((await readMemory(pair.id)).picked, undefined)
    }
    destination.records.pop()
    source.records.push(track('c', 'Gamma', { entryId: 's3' }))
    destination.catalog.push(track('yc', 'Gamma'))
    await engine.runScheduled(pair.id, factory)
    await engine.runScheduled(pair.id, factory)
    assert.deepEqual([...held(destination)].sort(), ['ya', 'yb', 'yc'], how)
    assert.equal(tried.filter((id) => id === 'live').length, how === 'shown as withdrawn' ? 0 : 1)
  }
})

test('a match the checks made is made anew when its entry is gone', async () => {
  await save({ auto: 'additions' })
  const destination = new Fake([], [track('old', 'Alpha')])
  const factory = factoryFor(new Fake([track('a', 'Alpha')]), destination)
  await engine.runScheduled(pair.id, factory)
  assert.deepEqual(held(destination), ['old'])
  assert.equal((await readMemory(pair.id)).picked, undefined)
  await engine.runScheduled(pair.id, factory)
  destination.catalog = [track('new', 'Alpha')]
  destination.records = [track('x', 'Else', { entryId: 'e9' })]
  await engine.runScheduled(pair.id, factory)
  assert.deepEqual(held(destination), ['x', 'new'])
})

test('a new playlist whose first apply was killed is not filled twice', async () => {
  await save({ auto: 'additions' })
  const names = ['Alpha', 'Beta', 'Gamma']
  const destination = new Fake(
    [],
    names.map((name) => track(`y${name}`, name)),
  )
  const factory = factoryFor(new Fake(names.map((name) => track(name, name))), destination)
  // What is on the disk when the process ends: nothing is saved after the last addition.
  const add = destination.add.bind(destination)
  const copy = `${bridge}-copy`
  destination.add = async (id, target, position) => {
    await add(id, target, position)
    if (destination.added.length === 3) await fs.cp(bridge, copy, { recursive: true })
  }
  await engine.runScheduled(pair.id, factory)
  await fs.rm(bridge, { recursive: true, force: true })
  await fs.rename(copy, bridge)
  await fs.rm(lock, { recursive: true, force: true })
  const tracks = destination.tracks.bind(destination)
  destination.tracks = async () => []
  await engine.runScheduled(pair.id, factory)
  assert.equal(destination.added.length, 3)
  destination.tracks = tracks
  await engine.runScheduled(pair.id, factory)
  assert.equal(destination.added.length, 3)
  assert.equal((await readMemory(pair.id)).before, undefined)
})

test('what one playlist held is kept while the other is written to', async () => {
  // Names restored by the reading after an apply, once the playlist read as empty.
  await save()
  const known = track('yb', 'Beta', { entryId: 'e2' })
  const dead = { id: 'dead', entryId: 'e2', title: 'Unavailable track', artist: '' }
  const destination = new Fake([], [track('ya', 'Alpha')])
  const source = new Fake([track('a', 'Alpha')])
  const factory = factoryFor(source, destination)
  await saveMemory(pair.id, { source: [], destination: [known], links: {}, verdicts: {} })
  const plan = await engine.previewPair(pair.id, factory)
  assert.deepEqual((await readMemory(pair.id)).before?.destination, [known])
  const memory = await readMemory(pair.id)
  memory.before!.source = [track('s', 'Before')]
  await saveMemory(pair.id, memory)
  const add = destination.add.bind(destination)
  destination.add = async (id, target, position) => {
    await add(id, target, position)
    destination.records.push({ ...dead, unavailable: true })
  }
  await engine.applyPlan(plan.id, factory)
  const after = await readMemory(pair.id)
  assert.equal(after.destination.find((item) => item.entryId === 'e2')?.title, 'Beta')
  assert.deepEqual(after.before, { source: [track('s', 'Before')] })
})

test('a playlist emptied by an apply is not taken for a suddenly empty one', async () => {
  await save({ mode: 'mirror' })
  const source = new Fake([])
  const destination = new Fake([track('ya', 'Alpha', { entryId: 'e1' })], [track('yb', 'Beta')])
  const factory = factoryFor(source, destination)
  const plan = await engine.previewPair(pair.id, factory)
  const tracks = destination.tracks.bind(destination)
  destination.tracks = async () => {
    if (destination.removed.length) throw new Error('The service stopped answering.')
    return tracks()
  }
  await engine.applyPlan(plan.id, factory).catch(() => {})
  destination.tracks = tracks
  source.records = [track('b', 'Beta')]
  assert.equal((await engine.previewPair(pair.id, factory)).emptied, undefined)
})

test('a chosen recording is forgotten once another match took its place', async () => {
  const chosen = track('live', 'Beta')
  await saveMemory(pair.id, {
    source: [],
    destination: [],
    links: { b: 'live', c: 'other' },
    verdicts: {},
    picked: { b: chosen, c: chosen, d: chosen },
  })
  assert.deepEqual((await readMemory(pair.id)).picked, { b: chosen })
})

test('a damaged memory file never stops a check', async () => {
  const file = path.join(bridge, 'pairs', `${pair.id}.json`)
  for (const damage of [
    { source: null },
    { source: [null, 'x', { title: 'No id' }] },
    { searches: { a: { at: new Date().toISOString(), candidates: [{ id: 'yb' }] } } },
    { links: null },
    { links: { a: 7 } },
    { verdicts: { 'source:a': null } },
    { searches: { a: {} } },
    { searches: { a: { at: '', candidates: [null] } } },
    { picked: { a: null } },
    { before: 'x' },
    { before: { source: 'x', destination: [null] } },
    [],
    7,
  ]) {
    await save()
    const factory = factoryFor(
      new Fake([track('a', 'Alpha')]),
      new Fake([], [track('ya', 'Alpha')]),
    )
    await engine.previewPair(pair.id, factory)
    await fs.writeFile(
      file,
      JSON.stringify(Array.isArray(damage) || typeof damage === 'number' ? damage : { ...damage }),
    )
    const plan = await engine.previewPair(pair.id, factory)
    assert.deepEqual([plan.additions.length, plan.emptied], [1, undefined], JSON.stringify(damage))
  }
})

test('an automatic run that holds back only removals says so, with the reason, once', async () => {
  const messages = async () => (await readState()).events.map((event) => event.message)
  const extras = (count: number) =>
    Array.from({ length: count }, (_, n) => track(`x${n}`, `Extra ${n}`, { entryId: `x${n}` }))
  // One track matches and eight would go: more than a quarter of the playlist.
  await save({ auto: 'all' })
  let destination = new Fake([track('ya', 'Alpha', { entryId: 'e1' }), ...extras(8)])
  let factory = factoryFor(new Fake([track('a', 'Alpha')]), destination)
  await engine.runScheduled(pair.id, factory)
  await engine.runScheduled(pair.id, factory)
  await engine.runScheduled(pair.id, factory)
  assert.deepEqual(destination.removed, [])
  assert.deepEqual(await messages(), [
    'Nothing applied: 8 removals wait for you, because one check would remove more than a quarter of the playlist.',
  ])
  let state = await readState()
  assert.equal(state.events[0].status, 'success')
  assert.equal(state.plans[0].state, 'pending')
  assert.equal(state.plans[0].removals.length, 8)
  // The destination changes, so other removals wait: this is said again.
  destination.records.pop()
  await engine.runScheduled(pair.id, factory)
  assert.equal(
    (await messages())[0],
    'Nothing applied: 7 removals wait for you, because one check would remove more than a quarter of the playlist.',
  )
  // A person can still apply them.
  state = await readState()
  assert.deepEqual(await engine.applyPlan(state.plans[0].id, factory), {
    added: 0,
    removed: 7,
    left: 0,
  })

  // The source reads empty: nothing matched, so nothing is removed.
  await fs.rm(bridge, { recursive: true, force: true })
  await save({ auto: 'all' })
  destination = new Fake([track('ya', 'Alpha', { entryId: 'e1' })])
  factory = factoryFor(new Fake([]), destination)
  await engine.runScheduled(pair.id, factory)
  await engine.runScheduled(pair.id, factory)
  assert.deepEqual(destination.removed, [])
  assert.deepEqual(await messages(), [
    'Nothing applied: 1 removal waits for you, because no track of the playlist matched.',
  ])

  // Additions are automatic, removals are not, and only removals wait.
  await fs.rm(bridge, { recursive: true, force: true })
  await save({ auto: 'additions' })
  destination = new Fake([track('ya', 'Alpha', { entryId: 'e1' }), ...extras(3)])
  factory = factoryFor(new Fake([track('a', 'Alpha')]), destination)
  await engine.runScheduled(pair.id, factory)
  await engine.runScheduled(pair.id, factory)
  assert.deepEqual(destination.removed, [])
  assert.deepEqual(await messages(), [
    'Nothing applied: 3 removals wait for you. This sync adds tracks automatically, and leaves removals to you.',
  ])

  // A service that cannot remove tracks.
  await fs.rm(bridge, { recursive: true, force: true })
  await save({ auto: 'all' })
  destination = new Fake([track('ya', 'Alpha', { entryId: 'e1' }), ...extras(1)])
  destination.canRemove = false
  factory = factoryFor(new Fake([track('a', 'Alpha')]), destination)
  await engine.runScheduled(pair.id, factory)
  assert.deepEqual(await messages(), [
    'Nothing applied: 1 removal waits for you, because Apple Music does not let apps remove playlist tracks.',
  ])
})

test('removals an automatic run may not make are named beside the tracks to decide', async () => {
  await save({ auto: 'all' })
  const destination = new Fake(
    [
      track('ya', 'Alpha', { entryId: 'e1' }),
      ...Array.from({ length: 8 }, (_, n) => track(`x${n}`, `Extra ${n}`, { entryId: `x${n}` })),
    ],
    [track('g1', 'Gamma', { album: 'One' }), track('g2', 'Gamma', { album: 'Two' })],
  )
  const source = new Fake([track('a', 'Alpha'), track('g', 'Gamma')])
  await engine.runScheduled(pair.id, factoryFor(source, destination))
  assert.deepEqual(destination.removed, [])
  assert.equal(
    (await readState()).events[0].message,
    'Nothing applied: 1 to decide, 8 removals wait for you, because one check would remove more than a quarter of the playlist.',
  )
})

test('several removals that wait are counted in the plural', async () => {
  await save({ auto: 'all' })
  const source = new Fake([1, 2, 3, 4].map((n) => track(`s${n}`, `T${n}`)).concat(track('g', 'G')))
  const destination = new Fake(
    [
      ...[1, 2, 3, 4].map((n) => track(`y${n}`, `T${n}`, { entryId: `e${n}` })),
      track('x1', 'Extra one', { entryId: 'x1' }),
      track('x2', 'Extra two', { entryId: 'x2' }),
    ],
    [track('g1', 'G', { album: 'One' }), track('g2', 'G', { album: 'Two' })],
  )
  await engine.runScheduled(pair.id, factoryFor(source, destination))
  assert.deepEqual(destination.removed, [])
  assert.equal(
    (await readState()).events[0].message,
    'Nothing applied: 1 to decide, 2 removals wait until it is decided.',
  )
})

test('a part applied whose playlist cannot be read again is not called applied', async () => {
  await save({ auto: 'all' })
  const source = new Fake([track('a', 'Alpha'), track('b', 'Beta'), track('c', 'Gamma')])
  const destination = new Fake(
    [track('ya', 'Alpha', { entryId: 'e1' })],
    [
      track('yb', 'Beta', { album: 'Album' }),
      track('yc1', 'Gamma', { album: 'One' }),
      track('yc2', 'Gamma', { album: 'Two' }),
    ],
  )
  const factory = factoryFor(source, destination)
  const plan = await engine.previewPair(pair.id, factory)
  destination.failTracksAfterAdd = true
  const result = await engine.applyPlan(plan.id, factory, { auto: true })
  assert.deepEqual(result, { added: 1, removed: 0, left: 1 })
  const state = await readState()
  // "Gamma" still waits, and stays listed.
  assert.equal(state.plans[0].state, 'failed')
  assert.deepEqual(
    state.plans[0].additions.map((match) => match.source.id),
    ['c'],
  )
  assert.equal(
    state.plans[0].error,
    'Added 1 track, but the playlist could not be read again afterwards. 1 change still waits. Select Check now.',
  )
  // The counts of what waits are left out: they were not read again.
  assert.equal(
    state.events[0].message,
    'Automatically added 1 track. The playlist could not be read again afterwards. Select Check now.',
  )
  assert.equal(state.events[0].status, 'error')
  // What is left cannot be applied from the old reading.
  await assert.rejects(engine.applyPlan(state.plans[0].id, factory), /out of date/)
})

test('everything applied stays applied when the playlist cannot be read again', async () => {
  const source = new Fake([track('a', 'Alpha'), track('b', 'Beta')])
  const destination = new Fake(
    [track('ya', 'Alpha', { entryId: 'e1' })],
    [track('yb', 'Beta', { album: 'Album' })],
  )
  const factory = factoryFor(source, destination)
  const plan = await engine.previewPair(pair.id, factory)
  destination.failTracksAfterAdd = true
  assert.deepEqual(await engine.applyPlan(plan.id, factory), { added: 1, removed: 0, left: 0 })
  const state = await readState()
  assert.equal(state.plans[0].state, 'applied')
  assert.equal(state.events[0].message, 'Added 1 track.')
})

test('the model’s doubt is shown beside the built-in findings, not in place of them', async () => {
  const rules = { ...DEFAULT_RULES, blocked: ['karaoke'] }
  const source = new Fake([track('one', 'One'), track('two', 'Two')])
  const destination = new Fake(
    [track('yk', 'Kept (Karaoke Version)', { entryId: 'e1' })],
    [
      track('k', 'One', { album: 'Karaoke Hits' }),
      track('hits', 'Two', { album: 'Greatest Hits' }),
    ],
  )
  const verify = async (items: AiItem[]): Promise<Array<AiResult | undefined>> =>
    items.map((item) => ({
      status: 'suspect',
      by: 'model',
      // For "hits" the model repeats a built-in finding in other letter case.
      issues:
        item.track.id === 'hits'
          ? ['compilation album', 'Sold as a budget release']
          : ['Not the original'],
    }))
  const { plan } = await engine.analyse({ ...pair, mode: 'add' }, source, destination, {
    ai: model,
    rules,
    verify,
  })
  const [one, two] = plan.additions
  assert.equal(one.verdict?.status, 'suspect')
  assert.equal(one.verdict?.by, 'model')
  assert.equal(one.verdict?.issues[0], 'Contains “karaoke”')
  assert.equal(one.verdict?.issues.includes('Not the original'), true)
  assert.equal(new Set(one.verdict?.issues).size, one.verdict?.issues.length)
  // The same finding is listed once, in the built-in wording or the model's.
  assert.deepEqual(two.verdict?.issues, ['compilation album', 'Sold as a budget release'])
  // An entry already on a playlist gets the same treatment.
  const kept = plan.issues?.find((issue) => issue.now?.id === 'yk')
  assert.equal(kept?.verdict?.issues[0], 'Contains “karaoke”')
  assert.equal(kept?.verdict?.issues.includes('Not the original'), true)
})

test('a lock whose owner’s number now belongs to another process is taken over at once', async (t) => {
  // The parent of this test process is running, and is not the lock's owner.
  const other = process.ppid
  const started = await storage.processStart(other)
  assert.equal(await storage.processStart(deadPid()), undefined)
  if (!started || !(await storage.processStart(process.pid))) {
    // No /proc here: a running process is taken to be the owner, as before.
    await fs.mkdir(lock, { recursive: true })
    await writeOwner({ pid: other, at: Date.now(), started: '1' })
    await assert.rejects(
      locked(async () => 'ran'),
      /still running/,
    )
    t.diagnostic('process start times cannot be read on this system')
    return
  }
  assert.match(started, /^\d+$/)
  // The same process as when the lock was taken: refused.
  await fs.mkdir(lock, { recursive: true })
  await writeOwner({ pid: other, at: Date.now(), started })
  await assert.rejects(
    locked(async () => 'ran'),
    /still running/,
  )
  // An owner file from before start times were recorded: refused, as before.
  await writeOwner({ pid: other, at: Date.now() })
  await assert.rejects(
    locked(async () => 'ran'),
    /still running/,
  )
  // Another start time: the owner is gone and its number was given out again.
  await writeOwner({ pid: other, at: Date.now(), started: String(Number(started) + 1) })
  assert.equal(await locked(async () => 'ran'), 'ran')
  // This process's own number under another start time is not this process.
  await fs.mkdir(lock)
  await writeOwner({ pid: process.pid, at: Date.now(), started: '1' })
  assert.equal(await locked(async () => 'ran'), 'ran')
  // The lock records the start time of the process that takes it.
  await locked(async () => {
    const owner = JSON.parse(await fs.readFile(path.join(lock, 'owner.json'), 'utf8'))
    assert.equal(owner.started, await storage.processStart(process.pid))
  })
  assert.deepEqual(
    (await fs.readdir(bridge)).filter((name) => name.startsWith('.operation-lock')),
    [],
  )
})

test('a second process holding the lock is respected while it runs and replaced once it is gone', async () => {
  const script = `
    process.env.CONFIG_DIR = ${JSON.stringify(directory)}
    const { locked } = await import(${JSON.stringify(new URL('../lib/bridge/storage.ts', import.meta.url).href)})
    await locked(async () => {
      console.log('held')
      await new Promise((resolve) => setTimeout(resolve, 60000))
    })`
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
    stdio: ['ignore', 'pipe', 'ignore'],
  })
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()))
  try {
    const held = await Promise.race([
      new Promise<string>((resolve) =>
        child.stdout.once('data', (data: Buffer) => resolve(String(data).trim())),
      ),
      exited.then(() => 'the process stopped before it took the lock'),
    ])
    assert.equal(held, 'held')
    const owner = JSON.parse(await fs.readFile(path.join(lock, 'owner.json'), 'utf8'))
    assert.equal(owner.pid, child.pid)
    await assert.rejects(
      locked(async () => 'ran'),
      /Another check or change is still running/,
    )
    child.kill('SIGKILL')
    await exited
    // The process left its lock behind. It is taken over without waiting ten minutes.
    await fs.stat(lock)
    assert.equal(await locked(async () => 'ran'), 'ran')
    assert.deepEqual(
      (await fs.readdir(bridge)).filter((name) => name.startsWith('.operation-lock')),
      [],
    )
  } finally {
    child.kill('SIGKILL')
    await exited
  }
})

test('a write that was turned away or failed on the service’s side is not counted', async () => {
  const provider = new YoutubeProvider('token')
  answers(status(429))
  await assert.rejects(provider.add('playlist', track('video')), /receiving too many requests/)
  answers(status(503))
  await assert.rejects(provider.add('playlist', track('video')), /answered with an error \(503\)/)
  answers(googleError('rateLimitExceeded'))
  await assert.rejects(provider.add('playlist', track('video')), /receiving too many requests/)
  answers(status(500))
  await assert.rejects(provider.listPlaylists(), /answered with an error \(500\)/)
  assert.equal((await readQuota()).used, 0)
  // A write that the service refused for another reason, or that got no
  // answer, may have been counted by the service, and is counted here.
  answers(status(404))
  await assert.rejects(provider.add('playlist', track('video')), /could not find/)
  assert.equal((await readQuota()).used, 50)
  globalThis.fetch = async () => {
    throw new TypeError('fetch failed')
  }
  await assert.rejects(provider.add('playlist', track('video')), /could not be reached/)
  assert.equal((await readQuota()).used, 100)
  answers(status(200, {}))
  await provider.add('playlist', track('video'))
  assert.equal((await readQuota()).used, 150)
})

test('the daily limit message says when the limit resets', async () => {
  answers(googleError('quotaExceeded'))
  await assert.rejects(new YoutubeProvider('token').listPlaylists(), (error: Error) => {
    assert.equal(
      error.message,
      'YouTube Music’s daily request limit was reached. It resets at midnight Pacific time. Select Check now after that.',
    )
    return true
  })
})

// --- Round 8 ---------------------------------------------------------------------

/** Apple Music as a fake: it cannot remove, searching is free, and a track is added at the end. */
const appleLike = (fake: Fake) => {
  fake.canRemove = false
  fake.freeSearch = true
  fake.search = async () => fake.catalog
  fake.add = async (_id, target) => {
    fake.added.push({ id: target.id })
    fake.records.push({ ...target, entryId: `entry-${target.id}` })
  }
  fake.remove = async () => {
    throw new Error('remove was called on a service that cannot remove')
  }
  return fake
}
const hits = { album: 'Greatest Hits', releaseDate: '1990', compilation: true }
const first = { album: 'First', releaseDate: '1984' }
/** YouTube Music copied to Apple Music. */
const toAppleFrom = (source: Fake, destination: Fake) => async (provider: string) =>
  provider === 'youtube' ? source : appleLike(destination)
const messages = async () => (await readState()).events.map((event) => event.message)
const replacedIn = async () =>
  (await readMemory(pair.id)).replaced?.map(({ at: _at, recording: _name, ...record }) => record)
const ids = (tracks: Track[] | undefined) => (tracks || []).map((item) => item.id)

test('two problem tracks that share one replacement: the second uses the entry the first added', async () => {
  await save({ source: 'youtube', auto: 'additions' })
  const source = new Fake([
    track('ya', 'Alpha', { entryId: 's1' }),
    track('yl', 'Alpha (Live)', { entryId: 's2' }),
  ])
  const destination = new Fake(
    [
      track('a', 'Alpha', { entryId: 'd1', ...hits }),
      track('l', 'Alpha (Live)', { entryId: 'd2' }),
    ],
    [track('a2', 'Alpha', first)],
  )
  const factory = toAppleFrom(source, destination)
  let plan = await engine.previewPair(pair.id, factory)
  const problem = (id: string) =>
    plan.issues!.find((item) => item.side === 'destination' && item.now?.id === id)!
  let result = await engine.repairIssue(plan.id, problem('a').id, 'a2', factory)
  assert.equal(result.keptExisting, undefined)
  plan = result.plan!
  // The same recording is still offered for the live entry, and is suggested.
  assert.deepEqual(ids(problem('l').candidates), ['a2'])
  result = await engine.repairIssue(plan.id, problem('l').id, 'a2', factory)
  assert.equal(result.keptExisting, true)
  assert.equal(result.manualRemoval, true)
  assert.deepEqual(destination.added, [{ id: 'a2' }])
  plan = result.plan!
  assert.deepEqual(
    plan.removals.map((item) => [item.id, item.replaced, item.position]),
    [
      ['a', true, 0],
      ['l', true, 1],
    ],
  )
  // Neither source track is added again: they share the one entry.
  assert.deepEqual(plan.additions, [])
  assert.deepEqual(await replacedIn(), [
    { side: 'destination', entryId: 'd1', id: 'a', by: 'a2' },
    { side: 'destination', entryId: 'd2', id: 'l', by: 'a2' },
  ])
  const memory = await readMemory(pair.id)
  assert.deepEqual([memory.links.ya, memory.links.yl, memory.shared], ['a2', 'a2', ['yl']])
  assert.deepEqual(
    engine.compare(memory).rows.map((row) => [row.state, row.source?.id, row.destination?.id]),
    [
      ['same', 'ya', 'a2'],
      ['same', 'yl', 'a2'],
      ['extra', undefined, 'a'],
      ['extra', undefined, 'l'],
    ],
  )
  // Unattended runs add nothing for it either.
  await engine.runScheduled(pair.id, factory)
  await engine.runScheduled(pair.id, factory)
  assert.deepEqual(destination.added, [{ id: 'a2' }])
  // Once both old entries are removed by hand, nothing is left to do on Apple Music.
  destination.records = destination.records.filter((item) => item.id === 'a2')
  const done = await engine.previewPair(pair.id, factory)
  assert.deepEqual([done.removals, done.additions, done.blocked], [[], [], undefined])
  assert.equal((await readMemory(pair.id)).replaced, undefined)
})

test('the suggested recording is already in the playlist beside the flagged copy: it is used', async () => {
  await save({ source: 'youtube', auto: 'additions' })
  // The same song twice on both playlists; one copy on Apple Music is from a compilation.
  const source = new Fake([
    track('s1', 'Alpha', { entryId: 'e1' }),
    track('s1b', 'Alpha', { entryId: 'e2' }),
  ])
  const destination = new Fake(
    [
      track('a', 'Alpha', { entryId: 'd1', ...hits }),
      track('orig', 'Alpha', { entryId: 'd2', ...first }),
    ],
    [track('orig', 'Alpha', first)],
  )
  const factory = toAppleFrom(source, destination)
  const plan = await engine.previewPair(pair.id, factory)
  assert.deepEqual([plan.additions, plan.removals], [[], []])
  const [issue] = plan.issues!.filter((item) => item.side === 'destination')
  assert.deepEqual(
    [issue.now?.id, ids(issue.candidates), issue.suggestedId],
    ['a', ['orig'], 'orig'],
  )
  const result = await engine.repairIssue(plan.id, issue.id, 'orig', factory)
  assert.equal(result.keptExisting, true)
  assert.deepEqual(destination.added, [])
  const next = result.plan!
  assert.deepEqual(
    next.removals.map((item) => [item.entryId, item.replaced]),
    [['d1', true]],
  )
  assert.deepEqual([next.additions, next.issues?.filter((i) => i.side === 'destination')], [[], []])
  await engine.runScheduled(pair.id, factory)
  assert.deepEqual(destination.added, [])
  assert.deepEqual(await messages(), [
    'Nothing applied: 1 removal waits for you, because Apple Music does not let apps remove playlist tracks.',
    'Kept the recording of “Alpha” that was already in the playlist. Remove the old track yourself in Apple Music.',
  ])
})

test('a recording that cannot be the replacement is refused before anything is written', async () => {
  await save({ source: 'youtube' })
  const source = new Fake([
    track('ya', 'Alpha', { entryId: 's1' }),
    track('yb', 'Beta', { entryId: 's2' }),
  ])
  const destination = new Fake(
    [
      track('a', 'Alpha', { entryId: 'd1', ...hits }),
      track('b', 'Beta', { entryId: 'd2', ...hits }),
    ],
    [track('a2', 'Alpha', first)],
  )
  const factory = toAppleFrom(source, destination)
  const offer = async (planId: string, entryId: string, candidates: Track[]) => {
    const state = await readState()
    const issue = state.plans[0].issues!.find((item) => item.entryId === entryId)!
    issue.candidates = candidates
    await saveState(state)
    return engine.repairIssue(planId, issue.id, candidates[0].id, factory)
  }
  let plan = await engine.previewPair(pair.id, factory)
  // The entry itself.
  await assert.rejects(
    offer(plan.id, 'd1', [track('a', 'Alpha', hits)]),
    /^Error: That recording is the entry being replaced\. Choose another recording\. Nothing was done\.$/,
  )
  plan = (await offer(plan.id, 'd1', [track('a2', 'Alpha', first)])).plan!
  // An old entry that waits to be removed by hand is not a recording to keep.
  await assert.rejects(
    offer(plan.id, 'd2', [track('a', 'Alpha', hits)]),
    /^Error: That recording is an entry that was already replaced and is still in the playlist\. Choose another recording\. Nothing was done\.$/,
  )
  assert.deepEqual(destination.added, [{ id: 'a2' }])
  assert.equal((await readState()).plans[0].id, plan.id)
})

test('on the leading playlist, a replacement that is already there keeps its own counterpart', async () => {
  // Apple Music leads and cannot remove; YouTube Music follows.
  await save({ source: 'apple' })
  const source = appleLike(
    new Fake(
      [
        track('a', 'Alpha (Live)', { entryId: 'e1' }),
        track('a2', 'Alpha', { entryId: 'e2', ...first }),
      ],
      [track('a2', 'Alpha', first)],
    ),
  )
  const destination = new Fake([
    track('yl', 'Alpha (Live)', { entryId: 'd1' }),
    track('ya', 'Alpha', { entryId: 'd2' }),
  ])
  const factory = factoryFor(source, destination)
  const plan = await engine.previewPair(pair.id, factory)
  const issue = plan.issues!.find((item) => item.side === 'source')!
  assert.deepEqual(ids(issue.candidates), ['a2'])
  const result = await engine.repairIssue(plan.id, issue.id, 'a2', factory)
  assert.deepEqual([result.keptExisting, result.manualRemoval], [true, true])
  assert.deepEqual([source.added, destination.added, destination.removed], [[], [], []])
  assert.deepEqual(await replacedIn(), [{ side: 'source', entryId: 'e1', id: 'a', by: 'a2' }])
  // The old source entry no longer counts, so its counterpart is no longer on the source.
  assert.deepEqual(
    result.plan!.removals.map((item) => [item.id, item.replaced, item.position]),
    [['yl', undefined, 0]],
  )
  assert.equal(result.plan!.blocked, undefined)
  assert.equal((await readMemory(pair.id)).links.a2, undefined)
})

test('a reading that lags behind the add does not undo a replacement', async () => {
  await save({ source: 'youtube', auto: 'additions' })
  const source = new Fake([track('ya', 'Alpha', { entryId: 's1' })])
  const destination = new Fake(
    [track('a', 'Alpha', { entryId: 'd1', ...hits })],
    [track('a2', 'Alpha', first)],
  )
  const factory = toAppleFrom(source, destination)
  // Apple Music answers with the playlist as it was before the add.
  let lagging = false
  destination.tracks = async () =>
    destination.records.filter((item) => !lagging || item.id !== 'a2').map((item) => ({ ...item }))
  const plan = await engine.previewPair(pair.id, factory)
  lagging = true
  const result = await engine.repairIssue(plan.id, plan.issues![0].id, 'a2', factory)
  const settled = (next: typeof plan) => [
    ids(next.removals),
    next.additions,
    next.issues,
    next.unchanged,
  ]
  // The old entry is the removal to make; it is not a problem again, and the
  // replacement is not added a second time.
  assert.deepEqual(settled(result.plan!), [['a'], [], [], 1])
  await engine.runScheduled(pair.id, factory)
  assert.deepEqual(destination.added, [{ id: 'a2' }])
  assert.deepEqual(await replacedIn(), [{ side: 'destination', entryId: 'd1', id: 'a', by: 'a2' }])
  lagging = false
  assert.deepEqual(settled(await engine.previewPair(pair.id, factory)), [['a'], [], [], 1])
  // Ten minutes on, a reading without the replacement means the person removed
  // it: the old entry is judged like any other again.
  const age = async (minutes: number) => {
    const memory = await readMemory(pair.id)
    memory.replaced![0].at = new Date(Date.now() - minutes * 60_000).toISOString()
    await saveMemory(pair.id, memory)
  }
  lagging = true
  await age(9)
  assert.deepEqual(settled(await engine.previewPair(pair.id, factory)), [['a'], [], [], 1])
  await age(11)
  const judged = await engine.previewPair(pair.id, factory)
  assert.deepEqual([ids(judged.removals), judged.issues?.map((item) => item.now?.id)], [[], ['a']])
  assert.equal((await readMemory(pair.id)).replaced, undefined)
})

test('a replacement stops waiting at once when the old entry is gone, and when its record has no time', async () => {
  await save({ source: 'youtube' })
  const source = new Fake([track('ya', 'Alpha', { entryId: 's1' })])
  const destination = new Fake(
    [track('a', 'Alpha', { entryId: 'd1', ...hits })],
    [track('a2', 'Alpha', first)],
  )
  const factory = toAppleFrom(source, destination)
  const plan = await engine.previewPair(pair.id, factory)
  await engine.repairIssue(plan.id, plan.issues![0].id, 'a2', factory)
  const record = (await readMemory(pair.id)).replaced!
  // The person removed the old entry seconds later.
  const both = destination.records
  destination.records = both.filter((item) => item.id !== 'a')
  const done = await engine.previewPair(pair.id, factory)
  assert.deepEqual([done.removals, done.additions, done.issues], [[], [], []])
  assert.equal((await readMemory(pair.id)).replaced, undefined)
  // A record written before times were kept: the person removed the
  // replacement instead, and the old entry is a problem again.
  destination.records = both.filter((item) => item.id !== 'a2')
  const memory = await readMemory(pair.id)
  memory.replaced = record.map(({ at: _at, ...item }) => item)
  await saveMemory(pair.id, memory)
  const judged = await engine.previewPair(pair.id, factory)
  assert.deepEqual([ids(judged.removals), judged.issues?.map((item) => item.now?.id)], [[], ['a']])
  assert.equal((await readMemory(pair.id)).replaced, undefined)
})

test('on the leading playlist, a lagging reading does not list the counterpart for removal', async () => {
  await save({ source: 'apple', auto: 'all' })
  const source = appleLike(
    new Fake([track('a', 'Alpha (Live)', { entryId: 'e1' })], [track('a2', 'Alpha', first)]),
  )
  const destination = new Fake([track('ya', 'Alpha (Live)', { entryId: 'd1' })])
  const factory = factoryFor(source, destination)
  let lagging = false
  source.tracks = async () =>
    source.records.filter((item) => !lagging || item.id !== 'a2').map((item) => ({ ...item }))
  const plan = await engine.previewPair(pair.id, factory)
  const issue = plan.issues!.find((item) => item.side === 'source')!
  lagging = true
  const result = await engine.repairIssue(plan.id, issue.id, 'a2', factory)
  assert.deepEqual([ids(result.plan!.removals), result.plan!.additions], [[], []])
  await engine.runScheduled(pair.id, factory)
  assert.deepEqual([destination.removed, destination.added], [[], []])
  lagging = false
  const next = await engine.previewPair(pair.id, factory)
  assert.deepEqual([ids(next.removals), next.additions], [[], []])
})

test('saved replacements that are not whole records are left out', async () => {
  await save({ source: 'youtube' })
  const source = new Fake([track('ya', 'Alpha', { entryId: 's1' })])
  const destination = new Fake([
    track('a', 'Alpha', { entryId: 'd1', ...hits }),
    track('a2', 'Alpha', { entryId: 'd2', ...first }),
  ])
  const factory = toAppleFrom(source, destination)
  const good = { side: 'destination', entryId: 'd1', id: 'a', by: 'a2' }
  const write = (replaced: unknown) =>
    saveMemory(pair.id, { source: [], destination: [], links: {}, verdicts: {}, replaced } as never)
  for (const bad of [
    [null],
    ['x'],
    [{}],
    { a: 1 },
    'text',
    [{ side: 'destination', id: 5, by: null }],
  ]) {
    await write(bad)
    assert.equal((await readMemory(pair.id)).replaced, undefined, JSON.stringify(bad))
    const plan = await engine.previewPair(pair.id, factory)
    assert.equal(plan.issues?.length, 1, JSON.stringify(bad))
  }
  await write([null, { side: 'up', id: 'a', by: 'a2' }, { ...good, at: 'yesterday', more: 1 }, 7])
  assert.deepEqual((await readMemory(pair.id)).replaced, [good])
  const plan = await engine.previewPair(pair.id, factory)
  assert.deepEqual([ids(plan.removals), plan.issues], [['a'], []])
  assert.deepEqual(storage.cleanReplaced(undefined), [])
})

test('with a removal waiting by hand, automatic runs add tracks and say what waits once', async () => {
  for (const auto of ['additions', 'all'] as const) {
    await fs.rm(bridge, { recursive: true, force: true })
    await save({ source: 'youtube', auto })
    const source = new Fake([
      track('ya', 'Alpha', { entryId: 's1' }),
      track('yb', 'Beta', { entryId: 's2' }),
    ])
    const destination = new Fake(
      [track('a', 'Alpha', { entryId: 'd1', ...hits }), track('b', 'Beta', { entryId: 'd2' })],
      [track('a2', 'Alpha', first), track('g', 'Gamma', first), track('d', 'Delta', first)],
    )
    const factory = toAppleFrom(source, destination)
    appleLike(destination).search = async (wanted) =>
      destination.catalog.filter((item) => item.title === wanted.title)
    const plan = await engine.previewPair(pair.id, factory)
    await engine.repairIssue(plan.id, plan.issues![0].id, 'a2', factory)
    for (let run = 0; run < 3; run++) await engine.runScheduled(pair.id, factory)
    const waits =
      'Nothing applied: 1 removal waits for you, because Apple Music does not let apps remove playlist tracks.'
    const replaced =
      'Replaced “Alpha” with the “First” recording. Remove the old track in Apple Music.'
    assert.deepEqual(await messages(), [waits, replaced], auto)
    // Each new track is added, and the waiting removal is not reported after each.
    const added = 'Automatically added 1 track. 1 to remove yourself.'
    for (const [id, title] of [
      ['yg', 'Gamma'],
      ['yd', 'Delta'],
    ]) {
      source.records.push(track(id, title, { entryId: `s-${id}` }))
      for (let run = 0; run < 3; run++) await engine.runScheduled(pair.id, factory)
    }
    assert.deepEqual(await messages(), [added, added, waits, replaced], auto)
    assert.deepEqual(
      destination.added.map((item) => item.id),
      ['a2', 'g', 'd'],
    )
    // The removal is still listed, the pair has no error, and nothing loops.
    const state = await readState()
    assert.deepEqual(ids(state.plans[0].removals), ['a'])
    assert.equal(state.pairs[0].error, undefined)
  }
})

test('a removal says where its track is, also after an apply moved it', async () => {
  await save({ auto: 'additions' })
  const source = new Fake([track('a', 'Alpha'), track('b', 'Beta')])
  const destination = new Fake(
    [
      track('x', 'Extra', { entryId: 'e0' }),
      track('ya', 'Alpha', { entryId: 'e1' }),
      track('z', 'Other', { entryId: 'e2' }),
    ],
    [track('yb', 'Beta')],
  )
  // This service puts a new track first.
  destination.add = async (_id, target) => {
    destination.added.push({ id: target.id })
    destination.records.unshift({ ...target, entryId: `entry-${target.id}` })
  }
  const factory = factoryFor(source, destination)
  const plan = await engine.previewPair(pair.id, factory)
  const places = (removals: typeof plan.removals) =>
    removals.map((item) => [item.id, item.position, item.replaced])
  assert.deepEqual(places(plan.removals), [
    ['x', 0, undefined],
    ['z', 2, undefined],
  ])
  // The automatic run adds, and leaves the removals to the person.
  await engine.applyPlan(plan.id, factory, { auto: true })
  assert.deepEqual(places((await readState()).plans[0].removals), [
    ['x', 1, undefined],
    ['z', 3, undefined],
  ])
})

test('a replacement of a replacement hands its place on', async () => {
  await save({ source: 'youtube' })
  const source = new Fake([track('ya', 'Alpha', { entryId: 's1' })])
  const destination = new Fake(
    [track('a', 'Alpha', { entryId: 'd1', ...hits })],
    [
      track('c1', 'Alpha', { album: 'Best Of', releaseDate: '1995', compilation: true }),
      track('c2', 'Alpha', first),
    ],
  )
  const factory = toAppleFrom(source, destination)
  let plan = await engine.previewPair(pair.id, factory)
  // The person first picks another compilation, then the original.
  plan = (await engine.repairIssue(plan.id, plan.issues![0].id, 'c1', factory)).plan!
  assert.deepEqual([ids(plan.removals), plan.issues?.map((item) => item.now?.id)], [['a'], ['c1']])
  plan = (await engine.repairIssue(plan.id, plan.issues![0].id, 'c2', factory)).plan!
  assert.deepEqual([ids(plan.removals), plan.issues, plan.additions], [['a', 'c1'], [], []])
  assert.deepEqual(await replacedIn(), [
    { side: 'destination', entryId: 'd1', id: 'a', by: 'c2' },
    { side: 'destination', entryId: 'entry-c1', id: 'c1', by: 'c2' },
  ])
  assert.equal((await readMemory(pair.id)).links.ya, 'c2')
  // Removing the one in the middle leaves the first still to remove.
  destination.records = destination.records.filter((item) => item.id !== 'c1')
  plan = await engine.previewPair(pair.id, factory)
  assert.deepEqual([ids(plan.removals), plan.issues], [['a'], []])
  destination.records = destination.records.filter((item) => item.id !== 'a')
  plan = await engine.previewPair(pair.id, factory)
  assert.deepEqual([plan.removals, plan.issues, plan.additions], [[], [], []])
})

test('of two entries with the same recording, the one that was replaced is the one that goes', async () => {
  const lists = () => ({
    source: new Fake([
      track('ya', 'Alpha', { entryId: 's1' }),
      track('yb', 'Beta', { entryId: 's2' }),
      track('ya', 'Alpha', { entryId: 's3' }),
    ]),
    destination: new Fake(
      [
        track('a', 'Alpha', { entryId: 'd1', ...hits }),
        track('b', 'Beta', { entryId: 'd2' }),
        track('a', 'Alpha', { entryId: 'd3', ...hits }),
      ],
      [track('a2', 'Alpha', first)],
    ),
  })
  // Apple Music: the second copy becomes the removal to make by hand.
  await save({ source: 'youtube' })
  let { source, destination } = lists()
  let factory = toAppleFrom(source, destination)
  let plan = await engine.previewPair(pair.id, factory)
  let second = plan.issues!.find((item) => item.entryId === 'd3')!
  let next = (await engine.repairIssue(plan.id, second.id, 'a2', factory)).plan!
  assert.deepEqual(
    next.removals.map((item) => [item.entryId, item.position, item.replaced]),
    [['d3', 2, true]],
  )
  assert.deepEqual(
    next.issues?.map((item) => item.entryId),
    ['d1'],
  )
  assert.deepEqual(await replacedIn(), [{ side: 'destination', entryId: 'd3', id: 'a', by: 'a2' }])
  // YouTube Music: that entry is removed, and the other copy stays.
  await fs.rm(bridge, { recursive: true, force: true })
  await save({ source: 'apple' })
  ;({ source, destination } = lists())
  destination.freeSearch = true
  destination.search = async () => destination.catalog
  factory = factoryFor(source, destination)
  plan = await engine.previewPair(pair.id, factory)
  second = plan.issues!.find((item) => item.entryId === 'd3')!
  next = (await engine.repairIssue(plan.id, second.id, 'a2', factory)).plan!
  assert.deepEqual(destination.removed, ['d3'])
  assert.deepEqual(
    destination.records.map((item) => item.entryId),
    ['d1', 'd2', 'entry-a2'],
  )
  assert.deepEqual(
    next.issues?.map((item) => item.entryId),
    ['d1'],
  )
})

test('applying a removal takes the problem about that entry off the list', async () => {
  await save()
  const source = new Fake([track('a', 'Alpha')])
  const destination = new Fake([
    track('x', 'Extra (Live)', { entryId: 'e0' }),
    track('ya', 'Alpha', { entryId: 'e1' }),
    track('yl', 'Alpha (Live)', { entryId: 'e2' }),
  ])
  const factory = factoryFor(source, destination)
  const plan = await engine.previewPair(pair.id, factory)
  assert.deepEqual(ids(plan.removals), ['x', 'yl'])
  assert.deepEqual(
    plan.issues?.map((item) => [item.entryId, item.position]),
    [
      ['e0', 0],
      ['e2', 2],
    ],
  )
  // Only one of the two removals goes through.
  destination.remove = async (_id, target) => {
    if (target.entryId !== 'e0') throw new Error('The service did not answer.')
    destination.removed.push(target.entryId)
    destination.records = destination.records.filter((item) => item.entryId !== 'e0')
  }
  await assert.rejects(
    engine.applyPlan(plan.id, factory),
    /^Error: Removed 1 track, then stopped\. /,
  )
  // After a full apply, no problem is left about an entry that is gone.
  await fs.rm(bridge, { recursive: true, force: true })
  await save()
  const whole = new Fake([
    track('x', 'Extra (Live)', { entryId: 'e0' }),
    track('ya', 'Alpha', { entryId: 'e1' }),
    track('yl', 'Alpha (Live)', { entryId: 'e2' }),
  ])
  const again = await engine.previewPair(pair.id, factoryFor(source, whole))
  const result = await engine.applyPlan(again.id, factoryFor(source, whole))
  assert.deepEqual(result, { added: 0, removed: 2, left: 0 })
  const saved = (await readState()).plans[0]
  assert.deepEqual([saved.issues, saved.state], [[], 'applied'])
})

// --- Round 9 --------------------------------------------------------------------

const rowsOf = async () =>
  engine
    .compare(await readMemory(pair.id))
    .rows.map((row) => [row.state, row.source?.id, row.destination?.id])
/** Search for replacements of the entry, then replace it with `targetId`. */
const replaceEntry = async (
  factory: (provider: string) => Promise<MusicProvider>,
  entryId: string,
  targetId: string,
) => {
  const plan = await engine.previewPair(pair.id, factory)
  const issue = plan.issues!.find((item) => item.entryId === entryId)!
  const found = await engine.findReplacements(plan.id, issue.id, factory)
  return engine.repairIssue(found.id, issue.id, targetId, factory)
}
const sharedIn = async () => (await readMemory(pair.id)).shared
const writes = (fake: Fake) => [fake.added.map((item) => item.id), fake.removed]
const runs = async (factory: (provider: string) => Promise<MusicProvider>, times: number) => {
  for (let run = 0; run < times; run++) await engine.runScheduled(pair.id, factory)
}
/**
 * Apple Music copied to YouTube Music: "Alpha" twice and "Beta" on both, one
 * "Alpha" of the playlist copied to from a compilation. Once that entry is
 * replaced with the other one, source track `s1` shares entry `e2` with `s2`.
 */
const sharing = async (overrides: Partial<Pair> = {}) => {
  await save(overrides)
  const source = new Fake([
    track('s1', 'Alpha', { entryId: 'se1', album: 'X' }),
    track('s2', 'Alpha', { entryId: 'se2', ...first }),
    track('s3', 'Beta', { entryId: 'se3' }),
  ])
  const destination = new Fake(
    [
      track('d1', 'Alpha', { entryId: 'e1', ...hits }),
      track('d2', 'Alpha', { entryId: 'e2', ...first }),
      track('d3', 'Beta', { entryId: 'e3' }),
    ],
    [track('d2', 'Alpha', first), track('g1', 'Gamma')],
  )
  const factory = factoryFor(source, destination)
  const result = await replaceEntry(factory, 'e1', 'd2')
  assert.deepEqual([result.keptExisting, await sharedIn()], [true, ['s1']])
  destination.removed = []
  return { source, destination, factory }
}

test('a track that shares an entry is compared as the check counts it, wherever it stands', async () => {
  // The sharing track comes first on the playlist copied from.
  const { factory, destination } = await sharing()
  let plan = await engine.previewPair(pair.id, factory)
  assert.deepEqual([plan.unchanged, plan.additions, plan.removals], [3, [], []])
  assert.deepEqual(await rowsOf(), [
    ['same', 's1', 'd2'],
    ['same', 's2', 'd2'],
    ['same', 's3', 'd3'],
  ])
  assert.deepEqual(writes(destination), [[], []])

  // It comes after the track whose entry it shares.
  await fs.rm(bridge, { recursive: true, force: true })
  await save()
  const source = new Fake([
    track('s2', 'Alpha', { entryId: 'se2', ...first }),
    track('s1', 'Alpha', { entryId: 'se1', album: 'X' }),
  ])
  const after = new Fake(
    [
      track('d2', 'Alpha', { entryId: 'e2', ...first }),
      track('d1', 'Alpha', { entryId: 'e1', ...hits }),
    ],
    [track('d2', 'Alpha', first)],
  )
  await replaceEntry(factoryFor(source, after), 'e1', 'd2')
  plan = await engine.previewPair(pair.id, factoryFor(source, after))
  assert.deepEqual([plan.unchanged, plan.additions, await sharedIn()], [2, [], ['s1']])
  assert.deepEqual(await rowsOf(), [
    ['same', 's2', 'd2'],
    ['same', 's1', 'd2'],
  ])

  // Three copies of the song, and one entry left for all of them.
  await fs.rm(bridge, { recursive: true, force: true })
  await save({ auto: 'all' })
  const three = new Fake([
    track('s1', 'Alpha', { entryId: 'se1', album: 'X' }),
    track('s2', 'Alpha', { entryId: 'se2', ...first }),
    track('s3', 'Alpha', { entryId: 'se3', album: 'Y' }),
  ])
  const one = new Fake(
    [
      track('d1', 'Alpha', { entryId: 'e1', ...hits }),
      track('d2', 'Alpha', { entryId: 'e2', ...first }),
      track('d3', 'Alpha', { entryId: 'e3', ...hits }),
    ],
    [track('d2', 'Alpha', first)],
  )
  const both = factoryFor(three, one)
  await replaceEntry(both, 'e1', 'd2')
  await replaceEntry(both, 'e3', 'd2')
  plan = await engine.previewPair(pair.id, both)
  assert.deepEqual([plan.unchanged, plan.additions, plan.removals], [3, [], []])
  assert.deepEqual(await rowsOf(), [
    ['same', 's1', 'd2'],
    ['same', 's2', 'd2'],
    ['same', 's3', 'd2'],
  ])
  assert.deepEqual((await sharedIn())?.sort(), ['s1', 's3'])
  await runs(both, 3)
  assert.deepEqual([ids(one.records), one.added], [['d2'], []])
})

test('replacing a shared entry gives every track that shared it the new recording', async () => {
  for (const service of ['youtube', 'apple'] as const) {
    await fs.rm(bridge, { recursive: true, force: true })
    await save({ source: service === 'youtube' ? 'apple' : 'youtube', auto: 'all' })
    const source = new Fake([
      track('s1', 'Alpha', { entryId: 'se1' }),
      track('s2', 'Alpha (Live)', { entryId: 'se2' }),
    ])
    const destination = new Fake(
      [
        track('d1', 'Alpha', { entryId: 'e1', ...hits }),
        track('d2', 'Alpha (Live)', { entryId: 'e2' }),
      ],
      [track('d2', 'Alpha (Live)'), track('c9', 'Alpha', first)],
    )
    destination.search = async () => destination.catalog
    const factory =
      service === 'youtube' ? factoryFor(source, destination) : toAppleFrom(source, destination)
    await replaceEntry(factory, 'e1', 'd2')
    const memory = await readMemory(pair.id)
    assert.deepEqual([memory.links, memory.shared], [{ s1: 'd2' }, ['s1']], service)
    // The shared entry is itself replaced, with a recording that is added.
    const result = await replaceEntry(factory, 'e2', 'c9')
    assert.deepEqual((await readMemory(pair.id)).links, { s1: 'c9', s2: 'c9' }, service)
    assert.deepEqual(result.plan!.additions, [], service)
    await runs(factory, 3)
    assert.deepEqual(
      destination.added.map((item) => item.id),
      ['c9'],
      service,
    )
    assert.deepEqual(
      (await rowsOf()).filter((row) => row[0] !== 'extra'),
      [
        ['same', 's1', 'c9'],
        ['same', 's2', 'c9'],
      ],
      service,
    )
    assert.deepEqual((await readState()).plans[0].additions, [], service)
  }
})

test('where the service removes the old entry itself, a reading that lags behind the add adds nothing twice', async () => {
  for (const reads of ['one', 'every'] as const) {
    await fs.rm(bridge, { recursive: true, force: true })
    await save({ auto: 'all' })
    const source = new Fake([
      track('s1', 'Alpha', { entryId: 'se1' }),
      track('s2', 'Beta', { entryId: 'se2' }),
    ])
    const destination = new Fake(
      [track('d1', 'Alpha', { entryId: 'e1', ...hits }), track('d2', 'Beta', { entryId: 'e2' })],
      [track('c1', 'Alpha', first)],
    )
    const factory = factoryFor(source, destination)
    // From the add on, YouTube Music answers with the playlist as it was
    // before it: for one reading, or for every one.
    let behind = 0
    destination.tracks = async () => {
      const omit = behind-- > 0
      return destination.records
        .filter((item) => !omit || item.id !== 'c1')
        .map((item) => ({ ...item }))
    }
    const add = destination.add.bind(destination)
    destination.add = async (id, target, position) => {
      behind = reads === 'one' ? 1 : Infinity
      return add(id, target, position)
    }
    const plan = await engine.previewPair(pair.id, factory)
    const found = await engine.findReplacements(plan.id, plan.issues![0].id, factory)
    const result = await engine.repairIssue(found.id, found.issues![0].id, 'c1', factory)
    assert.deepEqual(
      [result.manualRemoval, result.plan!.additions, result.plan!.unchanged],
      [false, [], 2],
    )
    await runs(factory, 5)
    // Two writes: the add and the removal of the replacement itself.
    assert.deepEqual(writes(destination), [['c1'], ['e1']], reads)
    const kept = await replacedIn()
    if (reads === 'one') assert.equal(kept, undefined)
    else {
      assert.deepEqual(kept, [
        { side: 'destination', entryId: 'e1', id: 'd1', by: 'c1', removed: true },
      ])
      // Ten minutes on, a recording the service still does not list is not there.
      const memory = await readMemory(pair.id)
      memory.replaced![0].at = new Date(Date.now() - 11 * 60_000).toISOString()
      await saveMemory(pair.id, memory)
      const late = await engine.previewPair(pair.id, factory)
      assert.deepEqual(
        late.additions.map((match) => match.source.id),
        ['s1'],
      )
      assert.equal((await readMemory(pair.id)).replaced, undefined)
    }
  }
})

test('a replacement counts for ten minutes even when the person removed the old entry at once', async () => {
  await save({ source: 'youtube', auto: 'all' })
  const source = new Fake([track('ya', 'Alpha', { entryId: 's1' })])
  const destination = new Fake(
    [track('a', 'Alpha', { entryId: 'd1', ...hits })],
    [track('a2', 'Alpha', first)],
  )
  const factory = toAppleFrom(source, destination)
  const plan = await engine.previewPair(pair.id, factory)
  await engine.repairIssue(plan.id, plan.issues![0].id, 'a2', factory)
  // The person removed the old entry, and Apple Music does not list the new one yet.
  destination.tracks = async () => []
  const next = await engine.previewPair(pair.id, factory)
  assert.deepEqual([next.additions, next.removals, next.unchanged], [[], [], 1])
  await runs(factory, 3)
  assert.deepEqual(destination.added, [{ id: 'a2' }])
  assert.deepEqual(await replacedIn(), [{ side: 'destination', entryId: 'd1', id: 'a', by: 'a2' }])
})

test('a replacement dated in the future is not trusted, and a share list that is not a list is none', async () => {
  for (const removed of [false, true]) {
    await fs.rm(bridge, { recursive: true, force: true })
    await save({ source: removed ? 'apple' : 'youtube' })
    const source = new Fake([track('ya', 'Alpha', { entryId: 's1' })])
    const destination = new Fake(
      [track('a', 'Alpha', { entryId: 'd1', ...hits })],
      [track('a2', 'Alpha', first)],
    )
    const factory = removed ? factoryFor(source, destination) : toAppleFrom(source, destination)
    const read = destination.tracks.bind(destination)
    await replaceEntry(factory, 'd1', 'a2')
    const memory = await readMemory(pair.id)
    if (removed)
      memory.replaced = [{ side: 'destination', entryId: 'd1', id: 'a', by: 'a2', removed: true }]
    memory.replaced![0].at = '2099-01-01T00:00:00Z'
    await saveMemory(pair.id, memory)
    // Another entry is there, as an empty playlist would make this wait.
    destination.tracks = async () => [
      ...(await read()).filter((item) => item.id !== 'a2'),
      track('other', 'Other', { entryId: 'd9' }),
    ]
    const plan = await engine.previewPair(pair.id, factory)
    // The record is dropped: the old entry is a problem again where it still
    // is, and the track is one to add where it is not.
    assert.equal((await readMemory(pair.id)).replaced, undefined, String(removed))
    assert.deepEqual(
      [plan.issues?.map((item) => item.now?.id), plan.additions.map((match) => match.source.id)],
      removed ? [[], ['ya']] : [['a'], []],
    )
  }
  const { factory } = await sharing()
  for (const bad of [{ s1: true }, 's1', 7, [5, null, { id: 's1' }]]) {
    const memory = await readMemory(pair.id)
    await saveMemory(pair.id, { ...memory, shared: bad } as never)
    assert.equal(engine.compare({ ...memory, shared: bad } as never).rows.length, 3)
    const plan = await engine.previewPair(pair.id, factory)
    // Without the share, the one entry is the linked track's own, and the
    // other track is one to add.
    assert.deepEqual(
      [plan.additions.map((match) => match.source.id), await sharedIn()],
      [['s2'], undefined],
      JSON.stringify(bad),
    )
    await saveMemory(pair.id, memory)
  }
})

test('a share lasts while its entry does: either track may leave the leading playlist and return', async () => {
  const { source, destination, factory } = await sharing({ auto: 'all' })
  const whole = source.records
  const settled = async () => {
    await runs(factory, 2)
    const plan = (await readState()).plans[0]
    return [plan.additions.length, plan.removals.length, writes(destination), await sharedIn()]
  }
  const quiet = [0, 0, [[], []], ['s1']]
  // The sharing track leaves and returns.
  source.records = whole.filter((item) => item.id !== 's1')
  assert.deepEqual(await settled(), quiet)
  source.records = whole
  assert.deepEqual(await settled(), quiet)
  // So does the track whose entry it is: the sharing track then holds the entry.
  source.records = whole.filter((item) => item.id !== 's2')
  assert.deepEqual(await settled(), quiet)
  assert.deepEqual(await rowsOf(), [
    ['same', 's1', 'd2'],
    ['same', 's3', 'd3'],
  ])
  source.records = whole
  assert.deepEqual(await settled(), quiet)
  assert.deepEqual(await rowsOf(), [
    ['same', 's1', 'd2'],
    ['same', 's2', 'd2'],
    ['same', 's3', 'd3'],
  ])
  // A spare copy appears: the sharing track takes it, and nothing is removed.
  destination.records.push(track('d2', 'Alpha', { entryId: 'spare', ...first }))
  assert.deepEqual(await settled(), quiet)
  destination.records = destination.records.filter((item) => item.entryId !== 'spare')
  assert.deepEqual(await settled(), quiet)
})

test('a share ends when the person removes the shared entry', async () => {
  const { destination, factory } = await sharing()
  destination.records = destination.records.filter((item) => item.entryId !== 'e2')
  const plan = await engine.previewPair(pair.id, factory)
  // Both tracks are without an entry, and both are listed to add.
  assert.deepEqual(
    plan.additions.map((match) => [match.source.id, match.target?.id]),
    [
      ['s1', 'd2'],
      ['s2', 'd2'],
    ],
  )
  assert.equal(await sharedIn(), undefined)
})

test('ten automatic runs write nothing for a shared entry, and remove it once both tracks are gone', async () => {
  const { source, destination, factory } = await sharing({ auto: 'all' })
  await runs(factory, 10)
  assert.deepEqual(writes(destination), [[], []])
  // A new track is added beside it.
  source.records.push(track('s4', 'Gamma', { entryId: 'se4' }))
  await runs(factory, 3)
  assert.deepEqual(writes(destination), [['g1'], []])
  source.records = source.records.filter((item) => item.id !== 's2')
  await runs(factory, 3)
  assert.deepEqual(writes(destination), [['g1'], []])
  source.records = source.records.filter((item) => item.id !== 's1')
  await runs(factory, 3)
  assert.deepEqual(writes(destination), [['g1'], ['e2']])
  assert.deepEqual([ids(destination.records), await sharedIn()], [['d3', 'g1'], undefined])
})

test('on the leading playlist, keeping the recording that is there removes the old one’s counterpart once', async () => {
  // Apple Music leads and cannot remove; YouTube Music follows on its own.
  await save({ source: 'apple', auto: 'all' })
  const source = appleLike(
    new Fake(
      [
        track('s1', 'Alpha', { entryId: 'se1', ...hits }),
        track('s2', 'Alpha', { entryId: 'se2', ...first }),
        track('s3', 'Beta', { entryId: 'se3' }),
      ],
      [track('s2', 'Alpha', first)],
    ),
  )
  const destination = new Fake([
    track('d1', 'Alpha', { entryId: 'e1' }),
    track('d2', 'Alpha', { entryId: 'e2' }),
    track('d3', 'Beta', { entryId: 'e3' }),
  ])
  const factory = factoryFor(source, destination)
  const plan = await engine.previewPair(pair.id, factory)
  const issue = plan.issues!.find((item) => item.side === 'source')!
  const result = await engine.repairIssue(plan.id, issue.id, 's2', factory)
  assert.deepEqual([result.keptExisting, result.manualRemoval], [true, true])
  // One "Alpha" is left on Apple Music, so one of the two leaves YouTube Music.
  assert.equal(result.plan!.removals.length, 1)
  await runs(factory, 10)
  assert.deepEqual([source.added, destination.added, destination.removed.length], [[], [], 1])
  assert.deepEqual(
    (await rowsOf()).filter((row) => row[0] !== 'extra').map((row) => [row[0], row[1]]),
    [
      ['same', 's2'],
      ['same', 's3'],
    ],
  )
  // The person removes the old entry on Apple Music: nothing more is written.
  source.records = source.records.filter((item) => item.entryId !== 'se1')
  await runs(factory, 3)
  assert.deepEqual([destination.added, destination.removed.length], [[], 1])
  assert.equal((await readMemory(pair.id)).replaced, undefined)
})

test('choosing a recording that is another track’s entry uses that entry, and adds nothing', async () => {
  const { source, destination, factory } = await sharing({ mode: 'add' })
  destination.catalog = [track('d2', 'Alpha', first), track('c9', 'Alpha', { album: 'Other' })]
  source.records.push(track('s5', 'Alpha', { entryId: 'se5', album: 'Third' }))
  const plan = await engine.previewPair(pair.id, factory)
  assert.deepEqual(
    plan.additions.map((match) => [match.source.id, ids(match.candidates).sort()]),
    [['s5', ['c9', 'd2']]],
  )
  const chosen = await engine.resolveMatch(plan.id, 's5', 'd2')
  assert.deepEqual([chosen.additions, chosen.unchanged], [[], 4])
  const memory = await readMemory(pair.id)
  assert.deepEqual([memory.links.s5, memory.shared], ['d2', ['s1', 's5']])
  // Nothing is left to write.
  assert.deepEqual(await engine.applyPlan(chosen.id, factory), { added: 0, removed: 0, left: 0 })
  await runs(factory, 2)
  assert.deepEqual(writes(destination), [[], []])
  const next = await engine.previewPair(pair.id, factory)
  assert.deepEqual([next.additions, next.unchanged], [[], 4])
  assert.equal(engine.compare(await readMemory(pair.id)).missing, 0)
  // Choosing another recording later gives the track an entry of its own.
  source.records.push(track('s6', 'Alpha', { entryId: 'se6', album: 'Fourth' }))
  const again = await engine.previewPair(pair.id, factory)
  const own = await engine.resolveMatch(again.id, 's6', 'c9')
  assert.deepEqual(
    own.additions.map((match) => [match.source.id, match.target?.id]),
    [['s6', 'c9']],
  )
  await engine.applyPlan(own.id, factory)
  assert.deepEqual(writes(destination), [['c9'], []])
  assert.deepEqual((await sharedIn())?.sort(), ['s1', 's5'])
})

test('recordings found for one problem track are still listed after another is replaced', async () => {
  await save()
  const song = (id: string, number: number, extra: Partial<Track>) =>
    track(id, `Song ${number}`, { entryId: `e-${id}`, ...extra })
  const source = new Fake([1, 2, 3].map((n) => song(`s${n}`, n, {})))
  const destination = new Fake(
    [1, 2, 3].map((n) => song(`d${n}`, n, hits)),
    [1, 2, 3].map((n) => track(`o${n}`, `Song ${n}`, first)),
  )
  const factory = factoryFor(source, destination)
  let plan = await engine.previewPair(pair.id, factory)
  const problem = (id: string) => plan.issues!.find((item) => item.now?.id === id)!
  const listed = (id: string) => [
    problem(id).searched,
    ids(problem(id).candidates),
    problem(id).suggestedId,
  ]
  assert.deepEqual(destination.searches, [])
  for (const id of ['d1', 'd2'])
    plan = await engine.findReplacements(plan.id, problem(id).id, factory)
  assert.deepEqual(destination.searches, ['d1', 'd2'])
  // The replacement is followed by a check, which lists the problems anew.
  plan = (await engine.repairIssue(plan.id, problem('d1').id, 'o1', factory)).plan!
  assert.deepEqual(listed('d2'), [true, ['o2'], 'o2'])
  // An entry nobody searched for gets nothing from another entry's search.
  assert.deepEqual(listed('d3'), [undefined, [], undefined])
  plan = (await engine.repairIssue(plan.id, problem('d2').id, 'o2', factory)).plan!
  // Two problems, two searches.
  assert.deepEqual(destination.searches, ['d1', 'd2'])
  assert.deepEqual(ids(destination.records), ['o1', 'o2', 'd3'])

  // The search is kept for a week, like the others.
  plan = await engine.findReplacements(plan.id, problem('d3').id, factory)
  assert.deepEqual(listed('d3'), [true, ['o3'], 'o3'])
  const age = async (days: number) => {
    const memory = await readMemory(pair.id)
    memory.searches!['issue:destination:d3'].at = new Date(
      Date.now() - days * 24 * 3600_000,
    ).toISOString()
    await saveMemory(pair.id, memory)
  }
  await age(6)
  plan = await engine.previewPair(pair.id, factory)
  assert.deepEqual(listed('d3'), [true, ['o3'], 'o3'])
  await age(8)
  plan = await engine.previewPair(pair.id, factory)
  assert.deepEqual(listed('d3'), [undefined, [], undefined])
  assert.equal((await readMemory(pair.id)).searches?.['issue:destination:d3'], undefined)
  assert.deepEqual(destination.searches, ['d1', 'd2', 'd3'])
})

test('recordings a person searched for by words stay listed after a check, as they were', async () => {
  await save()
  const source = new Fake([track('s1', 'Alpha', { entryId: 'se1' })])
  const destination = new Fake(
    [track('d1', 'Alpha', { entryId: 'e1', ...hits })],
    [track('o1', 'Alpha', first)],
  )
  const typed: Track[] = [track('w1', 'Something Else', { artist: 'Other' })]
  destination.searchText = (async () => typed) as unknown as Fake['searchText']
  const factory = factoryFor(source, destination)
  let plan = await engine.previewPair(pair.id, factory)
  plan = await engine.findReplacements(plan.id, plan.issues![0].id, factory)
  plan = await engine.findReplacements(plan.id, plan.issues![0].id, factory, 'something else')
  assert.deepEqual(ids(plan.issues![0].candidates), ['w1', 'o1'])
  plan = await engine.previewPair(pair.id, factory)
  assert.deepEqual(
    [ids(plan.issues![0].candidates), plan.issues![0].searched, plan.issues![0].suggestedId],
    [['w1', 'o1'], true, 'o1'],
  )
  // A candidate the rules now flag is still listed, and no longer suggested.
  await storage.saveRules({ ...DEFAULT_RULES, blocked: ['Alpha'] })
  plan = await engine.previewPair(pair.id, factory)
  const flagged = plan.issues!.find((item) => item.side === 'destination')!
  assert.deepEqual([ids(flagged.candidates), flagged.suggestedId], [['w1', 'o1'], undefined])
})

// --- Round 15: a playlist that changed since the check is not written to ----------

test('Apply writes nothing when either playlist changed since the check', async () => {
  for (const changed of ['source', 'destination'] as const) {
    await save()
    const source = new Fake([track('a', 'Alpha')])
    const destination = new Fake([track('y', 'Old', { entryId: 'e1' })], [track('ya', 'Alpha')])
    const factory = factoryFor(source, destination)
    const plan = await engine.previewPair(pair.id, factory)
    assert.deepEqual([plan.additions.length, plan.removals.length], [1, 1])
    const side = changed === 'source' ? source : destination
    side.records.push(track('new', 'Added Meanwhile', { entryId: 'e9' }))
    await assert.rejects(
      engine.applyPlan(plan.id, factory),
      /A playlist has changed since the last check/,
      changed,
    )
    assert.deepEqual([destination.added, destination.removed], [[], []], changed)
    assert.equal((await readState()).plans[0].state, 'failed', changed)
  }
})

test('a replacement writes nothing when its playlist changed since the check', async () => {
  const source = new Fake([track('a', 'Alpha')])
  const destination = new Fake(
    [track('ya', 'Alpha', { entryId: 'e1', unavailable: true })],
    [track('yb', 'Alpha')],
  )
  destination.searchText = async () => destination.catalog
  const factory = factoryFor(source, destination)
  let plan = await engine.previewPair(pair.id, factory)
  const issue = plan.issues![0].id
  plan = await engine.findReplacements(plan.id, issue, factory, 'Alpha')
  destination.records.unshift(track('new', 'Added Meanwhile', { entryId: 'e9' }))
  await assert.rejects(engine.repairIssue(plan.id, issue, 'yb', factory), /changed/)
  assert.deepEqual([destination.added, destination.removed], [[], []])
})

test('a state file that cannot be read is an error, and is not replaced', async () => {
  const file = path.join(bridge, 'state.json')
  await fs.writeFile(file, '{"pairs": [')
  await assert.rejects(readState(), /The saved state\.json is invalid/)
  await assert.rejects(
    engine.previewPair(pair.id, factoryFor(new Fake([]), new Fake([]))),
    /invalid/,
  )
  assert.equal(await fs.readFile(file, 'utf8'), '{"pairs": [')
})

test('a running check names its sync until it ends, and one whose process is gone does not', async () => {
  const { runningCheck } = storage
  assert.equal(await runningCheck(), undefined)
  await locked(async () => assert.equal(await runningCheck(), 'a'), 'a')
  assert.equal(await runningCheck(), undefined)
  // Any other action holds the lock without being a check.
  await locked(async () => assert.equal(await runningCheck(), undefined))
  await fs.mkdir(lock)
  await fs.writeFile(
    path.join(lock, 'owner.json'),
    JSON.stringify({
      host: os.hostname(),
      token: 'x',
      pid: deadPid(),
      at: Date.now(),
      checking: 'a',
    }),
  )
  assert.equal(await runningCheck(), undefined)
  await fs.rm(lock, { recursive: true })
})
