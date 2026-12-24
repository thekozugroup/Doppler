import { after, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { Pair, Track } from '../lib/bridge/types.ts'
import type { MusicProvider } from '../lib/bridge/providers.ts'
import { eraIssues, rankByEra } from '../lib/bridge/era.ts'
import { chooseMatch, normalize, sameTrack } from '../lib/bridge/matching.ts'

const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'gamdl-era-'))
process.env.CONFIG_DIR = directory
const engine = await import('../lib/bridge/engine.ts')
const { readState, saveState, readMemory } = await import('../lib/bridge/storage.ts')
const ai = await import('../lib/bridge/ai.ts')
const originalFetch = globalThis.fetch
after(async () => {
  globalThis.fetch = originalFetch
  await fs.rm(directory, { recursive: true, force: true })
})
const pair: Pair = {
  id: 'pair',
  name: 'Eighties',
  source: 'youtube',
  sourceId: 'source',
  destinationId: 'destination',
  sourceName: 'Eighties',
  destinationName: 'Eighties',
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
  added: Array<{ id: string; position?: number }> = []
  removed: string[] = []
  searches = 0
  canRemove = true
  freeSearch = false
  texts: string[] = []
  async searchText(query: string) {
    this.texts.push(query)
    return this.catalog.filter((t) => query.toLowerCase().includes(t.title.toLowerCase()))
  }
  constructor(records: Track[], catalog: Track[] = []) {
    this.records = records
    this.catalog = catalog
  }
  async listPlaylists() {
    return []
  }
  async tracks() {
    return this.records.map((item) => ({ ...item }))
  }
  async search(source: Track) {
    this.searches++
    return this.catalog.filter((t) => normalize(t.title) === normalize(source.title))
  }
  async add(_id: string, target: Track, position?: number) {
    this.added.push({ id: target.id, position })
    const entry = { ...target, entryId: `entry-${target.id}` }
    if (position === undefined) this.records.push(entry)
    else this.records.splice(position, 0, entry)
  }
  async remove(_id: string, target: Track) {
    this.removed.push(target.entryId || target.id)
    this.records = this.records.filter((t) =>
      target.entryId ? t.entryId !== target.entryId : t.id !== target.id,
    )
  }
}
const factoryFor = (source: Fake, destination: Fake) => async (provider: string) =>
  provider === pair.source ? source : destination
const save = (overrides: Partial<Pair> = {}) =>
  saveState({ pairs: [{ ...pair, ...overrides }], plans: [], events: [] })
beforeEach(async () => {
  await fs.rm(path.join(directory, 'bridge'), { recursive: true, force: true })
  await save()
})

test('rules flag versions and compilations but not look-alike titles', () => {
  const flagged: Array<[Partial<Track>, RegExp]> = [
    [{ title: 'Song (Live at Wembley)' }, /Live/],
    [{ title: 'Song - 2019 Remix' }, /Remix/],
    [{ title: 'Song (Extended Mix)' }, /Remix/],
    [{ title: 'Song (Karaoke Version)' }, /Cover/],
    [{ title: "Song (Taylor's Version)" }, /Re-recording/],
    [{ title: 'Song (sped up)' }, /Altered/],
    [{ title: 'Song (Alternate Version)' }, /Demo/],
    [{ title: 'Song (Alternate Take 2)' }, /Demo/],
    [{ title: 'Song [Take 12]' }, /Demo/],
    [{ title: 'Song (Take 1, 1965)' }, /Demo/],
    [{ title: 'Song (Take 3 / Mono)' }, /Demo/],
    [{ title: 'Song (Take 2 Mono)' }, /Demo/],
    [{ title: 'Song (Take 4, Master Take)' }, /Demo/],
    [{ title: 'Song (Take 5, Remake)' }, /Demo/],
    [{ title: 'Song (Take 6, False Start)' }, /Demo/],
    [{ title: 'Song (Take 1 / Remastered 2009)' }, /Demo/],
    [{ title: 'Song (Take 2, 6/16/65)' }, /Demo/],
    [{ title: 'Song (Take 1, June 1965)' }, /Demo/],
    [{ title: 'Song (Take 7 / Instrumental)' }, /Demo/],
    [{ title: 'Song (Take 3 - Stereo Version)' }, /Demo/],
    [{ title: 'Song (Take 3 Version)' }, /Demo/],
    [{ title: 'Song (Take 16 Version)' }, /Demo/],
    [{ title: 'Song (Take 6 / Mono)' }, /Demo/],
    ...'alternate,outtake,demo,mix,complete,remake,rehearsal,false start,breakdown,insert,master,remaster,remastered,instrumental,take 4,1965'
      .split(',')
      .map((note): [{ title: string }, RegExp] => [{ title: `Song (Take 2 ${note})` }, /Demo/]),
    [{ title: 'Song (Alternate)' }, /Demo/],
    [{ title: 'Song (Alternative Version)' }, /Demo/],
    [{ title: 'Song (Alt. Version)' }, /Demo/],
    [{ title: 'Song (Solo Piano)' }, /arrangement/i],
    [{ title: 'Song (Piano & Vocal)' }, /arrangement/i],
    [{ title: 'Song (Piano and Vocals)' }, /arrangement/i],
    [{ title: 'Song (Piano/Vocal)' }, /arrangement/i],
    [{ title: 'Song (Vocal & Piano)' }, /arrangement/i],
    [{ title: 'Song (Orchestra)' }, /arrangement/i],
    [{ title: 'Song (Strings)' }, /arrangement/i],
    [{ title: 'Song (String Quartet Version)' }, /arrangement/i],
    [{ title: 'Song (Piano Arrangement)' }, /arrangement/i],
    [{ title: 'Song (Strings Version)' }, /arrangement/i],
    [{ title: 'Song (Piano)' }, /arrangement/i],
    [{ title: 'Song (Orchestra Version)' }, /arrangement/i],
    [{ title: 'Song', album: 'Greatest Hits' }, /Compilation/],
    [{ title: 'Song', album: "NOW That's What I Call Music! 12" }, /Compilation/],
    [{ title: 'Song', album: 'The Best of Artist' }, /Compilation/],
    [{ title: 'Song', compilation: true }, /Compilation/],
    [{ title: 'Song', artist: 'Various Artists' }, /Compilation/],
  ]
  for (const [fields, pattern] of flagged)
    assert.match(eraIssues(track('x', 'x', fields)).join(), pattern, JSON.stringify(fields))
  const clean: Partial<Track>[] = [
    { title: 'Live and Let Die' },
    { title: 'Cover Me' },
    { title: 'Take 5' },
    { title: 'Piano Man' },
    { title: 'Alternative Ulster' },
    { title: 'Song (feat. Take 6)' },
    { title: 'Song (Take 6, Stevie Wonder)' },
    { title: 'Song (Take 6 Version)' },
    { title: 'Song (Take 6 / Stevie Wonder)' },
    { title: 'Song - Take 5, Pt. 2' },
    { title: 'Concerto (Piano Concerto No. 2)' },
    { title: 'Song (Remastered 2009)' },
    { title: 'Song (Radio Edit)' },
    { title: 'Song (Original Mix)' },
    { title: 'Song - Single Version' },
    { title: 'Song (feat. Guest)' },
    { title: 'Song', album: 'Thriller (Deluxe Edition)' },
    { title: 'Song', album: 'Alive!' },
  ]
  for (const fields of clean)
    assert.deepEqual(eraIssues(track('x', 'x', fields)), [], JSON.stringify(fields))
})
test('equal matches resolve to the original album, never to a compilation', () => {
  const source = track('s', 'Song', { isrc: 'US1' })
  const album = track('album', 'Song', {
    isrc: 'US1',
    album: 'First Album',
    releaseDate: '1983-01-01',
  })
  const hits = track('hits', 'Song', {
    isrc: 'US1',
    album: 'Greatest Hits',
    releaseDate: '1995-01-01',
  })
  assert.equal(chooseMatch(source, [hits, album]).target?.id, 'album')
  assert.deepEqual(
    rankByEra([hits, album]).map((t) => t.id),
    ['album', 'hits'],
  )
  // Two releases the rules cannot tell apart stay a person's decision…
  const twin = { ...album, id: 'twin', releaseDate: undefined }
  assert.equal(chooseMatch(source, [twin, { ...album, releaseDate: undefined }]).target, undefined)
  // …unless one is known to be earlier.
  const reissue = {
    ...album,
    id: 'reissue',
    album: 'First Album (Deluxe)',
    releaseDate: '2008-05-05',
  }
  assert.equal(chooseMatch(source, [reissue, album]).target?.id, 'album')
})
test('matching tolerates credits and remaster notes, not different recordings', () => {
  const a = track('a', 'Under Pressure (Remastered 2011)', { artist: 'Queen & David Bowie' })
  assert.equal(sameTrack(a, track('b', 'Under Pressure', { artist: 'Queen' })), true)
  assert.equal(sameTrack(a, track('b', 'Under Pressure (Live)', { artist: 'Queen' })), false)
  assert.equal(sameTrack(track('a', 'Song (feat. Guest)'), track('b', 'Song')), true)
  assert.equal(sameTrack(track('a', 'Song'), track('b', 'Song', { artist: 'Someone Else' })), false)
})
test('a flagged addition waits for a decision; keeping or skipping it is remembered', async () => {
  const source = new Fake([track('one'), track('two')])
  const destination = new Fake(
    [],
    [
      track('c-one', 'one', { album: 'Greatest Hits' }),
      track('c-two', 'two', { album: 'First Album' }),
    ],
  )
  const factory = factoryFor(source, destination)
  let plan = await engine.previewPair(pair.id, factory)
  assert.equal(plan.additions[0].verdict?.status, 'suspect')
  assert.equal(plan.additions[1].verdict?.status, 'clean')
  await assert.rejects(engine.applyPlan(plan.id, factory), /flagged by your library rules/)
  plan = await engine.acceptMatch(plan.id, 'one', 0)
  plan = await engine.skipMatch(plan.id, 'two', 1)
  assert.equal(plan.additions.length, 1)
  // A later check keeps both decisions and reuses the saved search.
  const searched = destination.searches
  plan = await engine.previewPair(pair.id, factory)
  assert.equal(destination.searches, searched)
  assert.equal(plan.additions.length, 1)
  assert.equal(plan.additions[0].verdict?.accepted, true)
  await engine.applyPlan(plan.id, factory)
  assert.deepEqual(
    destination.added.map((item) => item.id),
    ['c-one'],
  )
})
test('automatic apply adds only verified recordings and holds everything else', async () => {
  await save({ auto: 'additions' })
  const source = new Fake([track('one'), track('two'), track('three')])
  const destination = new Fake(
    [track('old', 'old', { entryId: 'e-old' })],
    [
      track('c-one', 'one', { album: 'First Album' }),
      track('c-two', 'two', { album: 'Best of Artist' }),
    ],
  )
  const factory = factoryFor(source, destination)
  await engine.runScheduled(pair.id, factory)
  assert.deepEqual(
    destination.added.map((item) => item.id),
    ['c-one'],
  )
  assert.deepEqual(destination.removed, [])
  const state = await readState()
  const plan = state.plans[0]
  assert.equal(plan.state, 'pending')
  assert.deepEqual(
    plan.additions.map((m) => m.source.id),
    ['two', 'three'],
  )
  assert.equal(plan.removals.length, 1)
  assert.match(
    state.events[0].message,
    /^Automatically added 1 track\. 2 to decide, 1 waiting to apply\.$/,
  )
  assert.equal((await readMemory(pair.id)).links.one, 'c-one')
})
test('automatic removals stop when they would take too much of the playlist', async () => {
  await save({ auto: 'all' })
  const many = Array.from({ length: 12 }, (_, i) => track(`d${i}`, `d${i}`, { entryId: `e${i}` }))
  const source = new Fake([track('d0')])
  const destination = new Fake(many)
  await engine.runScheduled(pair.id, factoryFor(source, destination))
  assert.deepEqual(destination.removed, [])
  // A small trim goes through.
  const few = new Fake([...many.slice(0, 11)])
  const trimmed = new Fake(many.map((t) => ({ ...t })))
  await engine.runScheduled(pair.id, factoryFor(few, trimmed))
  assert.deepEqual(trimmed.removed, ['e11'])
})
test('a withdrawn entry keeps its identity, is reported, and never causes a removal', async () => {
  const one = track('one', 'one', { entryId: 'e1' })
  const two = track('two', 'two', { entryId: 'e2' })
  const source = new Fake([one, two])
  const destination = new Fake([
    track('d-one', 'one', { entryId: 'x1' }),
    track('d-two', 'two', { entryId: 'x2' }),
  ])
  const factory = factoryFor(source, destination)
  await engine.previewPair(pair.id, factory)
  source.records[1] = {
    id: 'two',
    title: 'Deleted video',
    artist: '',
    entryId: 'e2',
    unavailable: true,
  }
  const plan = await engine.previewPair(pair.id, factory)
  assert.equal(plan.removals.length, 0)
  assert.equal(plan.additions.length, 0)
  assert.equal(plan.issues?.length, 1)
  assert.deepEqual(
    [plan.issues![0].kind, plan.issues![0].side, plan.issues![0].was?.title],
    ['unavailable', 'source', 'two'],
  )
  // Kept as it is: no longer reported, and still never a reason to remove.
  await engine.keepIssue(plan.id, plan.issues![0].id)
  const after = await engine.previewPair(pair.id, factory)
  assert.equal(after.issues?.length, 0)
  assert.equal(after.removals.length, 0)
})
test('an unidentified dead source entry holds removals back', async () => {
  const source = new Fake([
    { id: 'x', title: 'Deleted video', artist: 'Someone', entryId: 'e1', unavailable: true },
  ])
  const destination = new Fake([track('d-one', 'one', { entryId: 'x1' })])
  const plan = await engine.previewPair(pair.id, factoryFor(source, destination))
  assert.equal(plan.removals.length, 0)
  assert.equal(plan.removalsHeld, true)
  assert.equal(plan.additions.length, 0)
  // Still unknown on the next check: the placeholder is not mistaken for a title.
  const again = await engine.previewPair(pair.id, factoryFor(source, destination))
  assert.equal(again.issues?.[0].was, undefined)
  assert.equal(again.removalsHeld, true)
})
test('replacing a withdrawn entry adds in place, removes the dead one and re-checks', async () => {
  const source = new Fake(
    [track('one', 'one', { entryId: 'e1' }), track('two', 'two', { entryId: 'e2' })],
    [track('two-new', 'two', { album: 'First Album' })],
  )
  const destination = new Fake([track('d-one', 'one'), track('d-two', 'two')])
  const factory = factoryFor(source, destination)
  await engine.previewPair(pair.id, factory)
  source.records[0] = {
    id: 'one',
    title: 'Private video',
    artist: '',
    entryId: 'e1',
    unavailable: true,
  }
  source.catalog.push(track('one-new', 'one'))
  let plan = await engine.previewPair(pair.id, factory)
  const issue = plan.issues![0]
  await assert.rejects(engine.repairIssue(plan.id, issue.id, 'injected', factory), /search results/)
  plan = await engine.findReplacements(plan.id, issue.id, factory)
  const result = await engine.repairIssue(plan.id, issue.id, 'one-new', factory)
  assert.deepEqual(source.added, [{ id: 'one-new', position: 0 }])
  assert.deepEqual(source.removed, ['e1'])
  assert.deepEqual(
    source.records.map((t) => t.id),
    ['one-new', 'two'],
  )
  assert.equal(result.recheckFailed, undefined)
  assert.equal(result.plan?.issues?.length, 0)
  assert.equal(result.manualRemoval, false)
})
test('playlist entries that are not the original release are listed, and can be kept', async () => {
  const source = new Fake([
    track('one', 'one (Live)', { entryId: 'e1' }),
    track('two', 'two', { entryId: 'e2' }),
  ])
  const destination = new Fake([track('one', 'one (Live)'), track('two')])
  const factory = factoryFor(source, destination)
  let plan = await engine.previewPair(pair.id, factory)
  assert.deepEqual(
    plan.issues?.map((i) => [i.kind, i.side]),
    [
      ['not-original', 'source'],
      ['not-original', 'destination'],
    ],
  )
  plan = await engine.keepIssue(plan.id, plan.issues![0].id)
  plan = await engine.previewPair(pair.id, factory)
  assert.equal(plan.issues?.length, 0)
  await save({ eraCheck: false })
  assert.equal((await engine.previewPair(pair.id, factory)).issues?.length, 0)
})
test('comparison reports missing, extra and out-of-order tracks', async () => {
  const names = ['a', 'b', 'c', 'd']
  const source = new Fake(names.map((n) => track(n)))
  const destination = new Fake([track('b'), track('a'), track('d'), track('z')])
  const plan = await engine.previewPair(pair.id, factoryFor(source, destination))
  assert.equal(plan.outOfOrder, 1)
  const result = engine.compare(await readMemory(pair.id))
  assert.deepEqual(
    result.rows.map((row) => row.state),
    ['moved', 'same', 'missing', 'same', 'extra'],
  )
  assert.deepEqual([result.moved, result.missing, result.extra], [1, 1, 1])
  assert.deepEqual([...engine.outOfSequence([2, 0, 1, 3])], [0])
})

// --- Verifier model -----------------------------------------------------
const config = {
  enabled: true,
  preset: 'custom',
  baseUrl: 'https://llm.example/v1',
  model: 'small',
  apiKey: 'secret-key',
}
const reply = (results: unknown) =>
  Response.json({
    choices: [
      { message: { content: `Here you go:\n\`\`\`json\n${JSON.stringify({ results })}\n\`\`\`` } },
    ],
  })
test('verifier replies are validated and unsure or malformed answers are dropped', async () => {
  let request:
    | {
        url: string
        headers: Record<string, string>
        body: { model: string; messages: Array<{ content: string }> }
      }
    | undefined
  globalThis.fetch = async (input, init) => {
    request = {
      url: String(input),
      headers: init?.headers as Record<string, string>,
      body: JSON.parse(String(init?.body)),
    }
    return reply([
      {
        n: 1,
        original: false,
        confidence: 0.95,
        issues: ['Compilation'],
        originalAlbum: 'Thriller',
        originalYear: 1982,
        pick: 2,
      },
      { n: 2, original: true, confidence: 0.4 },
      { n: 3, original: 'yes', confidence: 1 },
      { n: 99, original: true, confidence: 1 },
    ])
  }
  const items = ['one', 'two', 'three'].map((id) => ({
    track: track(id),
    candidates: [track('c1'), track('c2')],
  }))
  const results = await ai.verifyTracks(items, config)
  assert.equal(request?.url, 'https://llm.example/v1/chat/completions')
  assert.equal(request?.headers.Authorization, 'Bearer secret-key')
  assert.equal(request?.body.model, 'small')
  assert.deepEqual(results[0], {
    status: 'suspect',
    by: 'model',
    issues: ['Compilation'],
    originalAlbum: 'Thriller',
    originalYear: 1982,
    pick: 1,
  })
  assert.equal(results[1], undefined)
  assert.equal(results[2], undefined)
})
test('a server that rejects response_format is retried without it', async () => {
  const bodies: Array<Record<string, unknown>> = []
  globalThis.fetch = async (_input, init) => {
    bodies.push(JSON.parse(String(init?.body)))
    return bodies.length === 1
      ? new Response('no', { status: 400 })
      : reply([{ n: 1, original: true, confidence: 0.9 }])
  }
  const [result] = await ai.verifyTracks([{ track: track('one'), candidates: [] }], config)
  assert.equal(result?.status, 'verified')
  assert.equal('response_format' in bodies[0], true)
  assert.equal('response_format' in bodies[1], false)
})
test('verifier settings stay private and the key follows its endpoint only', async () => {
  await ai.saveAi({
    enabled: true,
    baseUrl: 'https://llm.example/v1/',
    model: 'small',
    apiKey: 'secret-key',
  })
  const file = path.join(directory, 'bridge', 'ai.json')
  assert.equal((await fs.stat(file)).mode & 0o777, 0o600)
  const status = ai.aiStatus(await ai.readAi())
  assert.deepEqual(status, {
    enabled: true,
    preset: 'openrouter',
    baseUrl: 'https://llm.example/v1',
    model: 'small',
    hasKey: true,
  })
  assert.equal(JSON.stringify(status).includes('secret-key'), false)
  // Saving other fields keeps the key; moving the endpoint drops it.
  assert.equal((await ai.saveAi({ model: 'other' })).apiKey, 'secret-key')
  assert.equal((await ai.saveAi({ baseUrl: 'https://elsewhere.example/v1' })).apiKey, '')
  await assert.rejects(ai.saveAi({ baseUrl: 'ftp://x' }), /http/)
  await assert.rejects(ai.saveAi({ baseUrl: 'https://user:pw@x.example' }), /own field/)
})
test('the model can clear a rule flag, move a choice to a listed candidate, and never blocks a check', async () => {
  const source = new Fake([track('one'), track('two')])
  const destination = new Fake(
    [],
    [
      track('hits', 'one', { album: 'Greatest Hits', isrc: 'A' }),
      track('orig', 'one', { album: 'First Album', isrc: 'B' }),
      track('gold', 'two', { album: 'Greatest Hits Vol. 1' }),
    ],
  )
  source.records[0].isrc = 'A'
  const verify: typeof ai.verifyTracks = async (items) =>
    items.map((item) =>
      item.track.id === 'hits'
        ? {
            status: 'suspect',
            by: 'model',
            issues: ['Compilation'],
            pick: item.candidates.findIndex((c) => c.id === 'orig'),
          }
        : item.track.id === 'gold'
          ? { status: 'verified', by: 'model', issues: [] }
          : undefined,
    )
  const plan = await engine.buildPlan(pair, source, destination, { ai: config, verify })
  assert.equal(plan.additions[0].target?.id, 'orig')
  assert.equal(plan.additions[0].verdict?.status, 'verified')
  assert.equal(plan.additions[1].verdict?.status, 'verified')
  const failing: typeof ai.verifyTracks = async () => {
    throw new Error('The endpoint rejected the API key.')
  }
  const fallback = await engine.buildPlan(pair, source, destination, {
    ai: config,
    verify: failing,
  })
  assert.match(fallback.verifierError || '', /API key/)
  assert.equal(fallback.additions[1].verdict?.status, 'suspect')
})
