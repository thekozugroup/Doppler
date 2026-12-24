import { after, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { Pair, Track } from '../lib/bridge/types.ts'
import type { MusicProvider } from '../lib/bridge/providers.ts'
import { chooseMatch, fingerprint, normalize, sameTrack } from '../lib/bridge/matching.ts'

const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'gamdl-bridge-'))
process.env.CONFIG_DIR = directory
const { buildPlan, previewPair, applyPlan, resolveMatch, compare } =
  await import('../lib/bridge/engine.ts')
const { readState, saveState, locked, saveCredentials } = await import('../lib/bridge/storage.ts')
after(async () => {
  await fs.rm(directory, { recursive: true, force: true })
})
const pair: Pair = {
  id: 'pair',
  name: 'Night drive',
  source: 'apple',
  sourceId: 'source',
  destinationId: 'destination',
  sourceName: 'Night drive',
  destinationName: 'Driving',
  mode: 'mirror',
  interval: 3600,
  enabled: true,
}
const track = (id: string, title = id, artist = 'Artist'): Track => ({
  id,
  title,
  artist,
})
class FakeProvider implements MusicProvider {
  records: Track[]
  catalog: Track[]
  added: string[] = []
  removed: string[] = []
  failAdd = false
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
    return [...this.records]
  }
  async search(source: Track) {
    return this.catalog.filter((t) => normalize(t.title) === normalize(source.title))
  }
  async add(_id: string, target: Track) {
    if (this.failAdd) throw new Error('Service unavailable')
    this.added.push(target.id)
    this.records.push(target)
  }
  async remove(_id: string, target: Track) {
    this.removed.push(target.id)
    this.records = this.records.filter((t) => t.id !== target.id)
  }
}
beforeEach(async () => {
  await fs.rm(path.join(directory, 'bridge', 'pairs'), { recursive: true, force: true })
  await saveState({ pairs: [{ ...pair }], plans: [], events: [] })
})
test('matching preserves distinct recordings and refuses ties', () => {
  assert.equal(normalize('Beyoncé – Halo (Official Music Video)'), 'beyonce halo')
  assert.equal(sameTrack(track('a', 'Song'), track('b', 'Song (Live)')), false)
  const source = track('source', 'Halo')
  assert.equal(chooseMatch(source, [track('a', 'Halo'), track('b', 'Halo')]).target, undefined)
  assert.equal(chooseMatch(source, [track('a', 'Halo', 'Other artist')]).target, undefined)
  assert.equal(
    chooseMatch({ ...source, isrc: 'US123' }, [
      { ...track('a', 'Different metadata'), isrc: 'us123' },
    ]).target?.id,
    'a',
  )
})
test('preview identifies additions, removals and unchanged tracks without writing', async () => {
  const source = new FakeProvider([track('one'), track('two')])
  const destination = new FakeProvider(
    [track('one'), { ...track('old'), entryId: 'entry-old' }],
    [track('yt-two', 'two')],
  )
  const plan = await buildPlan(pair, source, destination)
  assert.equal(plan.unchanged, 1)
  assert.equal(plan.additions[0].target?.id, 'yt-two')
  assert.equal(plan.removals[0].entryId, 'entry-old')
  assert.deepEqual(destination.added, [])
  assert.deepEqual(destination.removed, [])
})
test('duplicate occurrences are counted rather than collapsed into a set', async () => {
  const plan = await buildPlan(
    pair,
    new FakeProvider([track('a')]),
    new FakeProvider([track('a'), { ...track('a'), entryId: 'second' }]),
  )
  assert.equal(plan.unchanged, 1)
  assert.equal(plan.removals.length, 1)
  assert.equal(plan.removals[0].entryId, 'second')
})
test('additions-only mode never offers removals', async () => {
  const plan = await buildPlan(
    { ...pair, mode: 'add' },
    new FakeProvider([]),
    new FakeProvider([track('old')]),
  )
  assert.deepEqual(plan.removals, [])
})
test('Apple Music removal limitations block applying the plan', async () => {
  const apple = new FakeProvider([track('old')])
  apple.canRemove = false
  const plan = await buildPlan({ ...pair, source: 'youtube' }, new FakeProvider([]), apple)
  assert.match(plan.blocked || '', /does not let apps remove/)
})
test('applying a preview writes only the destination and cannot be repeated', async () => {
  const source = new FakeProvider([track('one')])
  const destination = new FakeProvider([track('old')], [track('yt-one', 'one')])
  const factory = async (provider: string) => (provider === 'apple' ? source : destination)
  const plan = await previewPair(pair.id, factory)
  await applyPlan(plan.id, factory)
  assert.deepEqual(source.added, [])
  assert.deepEqual(source.removed, [])
  assert.deepEqual(destination.added, ['yt-one'])
  assert.deepEqual(destination.removed, ['old'])
  assert.equal((await readState()).events.length, 1)
  await assert.rejects(applyPlan(plan.id, factory), /out of date/)
})
test('a stale preview refuses all writes', async () => {
  const source = new FakeProvider([track('one')])
  const destination = new FakeProvider([], [track('yt-one', 'one')])
  const factory = async (provider: string) => (provider === 'apple' ? source : destination)
  const plan = await previewPair(pair.id, factory)
  source.records.push(track('new'))
  await assert.rejects(applyPlan(plan.id, factory), /has changed since/)
  assert.deepEqual(destination.added, [])
})
test('unmatched recordings prevent destructive application', async () => {
  const source = new FakeProvider([track('one')])
  const destination = new FakeProvider([track('old')])
  const factory = async (provider: string) => (provider === 'apple' ? source : destination)
  const plan = await previewPair(pair.id, factory)
  await assert.rejects(applyPlan(plan.id, factory), /Choose a recording/)
  assert.deepEqual(destination.removed, [])
})
test('failed additions stop removals and persist the partial outcome', async () => {
  const source = new FakeProvider([track('one')])
  const destination = new FakeProvider([track('old')], [track('yt-one', 'one')])
  destination.failAdd = true
  const factory = async (provider: string) => (provider === 'apple' ? source : destination)
  const plan = await previewPair(pair.id, factory)
  await assert.rejects(applyPlan(plan.id, factory), /^Error: Stopped at the first change\. /)
  assert.deepEqual(destination.removed, [])
  assert.equal((await readState()).plans[0].state, 'failed')
})
test('manual recording choices only accept preview candidates and rotate approval ID', async () => {
  const source = new FakeProvider([track('one')])
  const destination = new FakeProvider([], [track('a', 'one'), track('b', 'one')])
  const plan = await previewPair(pair.id, async (provider) =>
    provider === 'apple' ? source : destination,
  )
  await assert.rejects(resolveMatch(plan.id, 'one', 'injected-id'), /search results/)
  const resolved = await resolveMatch(plan.id, 'one', 'b')
  assert.notEqual(resolved.id, plan.id)
  assert.equal(resolved.additions[0].target?.id, 'b')
})
test('lock fails closed instead of allowing simultaneous remote writes', async () => {
  await locked(async () => {
    await assert.rejects(
      locked(async () => {}),
      /Another check or change is still running/,
    )
  })
})
test('credentials and sync state are private on disk', async () => {
  await saveCredentials({})
  assert.equal(
    (await fs.stat(path.join(directory, 'bridge', 'credentials.json'))).mode & 0o777,
    0o600,
  )
  assert.equal((await fs.stat(path.join(directory, 'bridge', 'state.json'))).mode & 0o777, 0o600)
})
test('fingerprints detect reordering and playlist entry replacement', () => {
  assert.notEqual(fingerprint([track('a'), track('b')]), fingerprint([track('b'), track('a')]))
  assert.notEqual(
    fingerprint([{ ...track('a'), entryId: 'old' }]),
    fingerprint([{ ...track('a'), entryId: 'new' }]),
  )
})

test('titles with "with" are compared by the artists of both tracks', () => {
  const same = (left: [string, string], right: [string, string]) => {
    const [a, b] = [left, right].map(([title, artist], at) => ({ id: `${at}`, title, artist }))
    assert.equal(sameTrack(a, b), sameTrack(b, a))
    return sameTrack(a, b)
  }
  // The same titles in turn: what is kept of a title does not hold for other artists.
  for (let turn = 0; turn < 2; turn++) {
    assert.equal(same(['Song (with Guest)', 'Main'], ['Song', 'Main, Guest']), true)
    assert.equal(same(['Song (with Guest)', 'Main'], ['Song', 'Main']), false)
    assert.equal(same(['Song w/ Guest', 'Main'], ['Song (feat. Guest)', 'Main']), true)
    assert.equal(same(['Song w/ Guest', 'Main'], ['Song', 'Main']), false)
    assert.equal(same(['Song \uff08\uff57ith Guest\uff09', 'Main'], ['Song', 'Main & Guest']), true)
    assert.equal(
      same(['Rock & Roll (with Guest)', 'Main & Guest'], ['Rock and Roll', 'Main']),
      true,
    )
    assert.equal(same(['Canción', 'Main'], ['Cancion', 'Main']), true)
    // What a note leaves of a word is still compared.
    for (const title of ['夢 (Remaster版)', '夢 (2012年Remaster)', "Song - L'Original Remastered"])
      assert.equal(
        same([title.replace(/^\S+/, '$& (with Guest)'), 'Main, Guest'], [title, 'Main, Guest']),
        true,
        title,
      )
  }
})

test('two large playlists with many missing tracks are compared quickly', () => {
  // One comparison holds up every other request, and each decision makes one.
  const kinds = ['Song', 'Canción', 'Song (feat. Guest)']
  const source = Array.from({ length: 2000 }, (_, at) => ({
    id: `s${at}`,
    title: `${at % 20 ? kinds[at % kinds.length] : 'Song with You'} ${at}`,
    artist: `Artist ${at}`,
  }))
  const destination = source.slice(1000).map((item, at) => ({ ...item, id: `d${at}` }))
  const memory = { source, destination, links: {}, verdicts: {} }
  const started = performance.now()
  assert.equal(compare(memory).rows.length, 2000)
  // It took 6 s when the titles were read again for every pair, and takes 0.1 s.
  assert.ok(performance.now() - started < 2000)
})
