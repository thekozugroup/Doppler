import { after, beforeEach, test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import type { Pair, Plan } from '../lib/bridge/types.ts'

// Round 13: the handlers of app/api/bridge/route.ts, called directly. As in
// proxy.test.ts, `next/server` and the `@/` alias cannot be resolved outside
// a Next build, so the shipped file is loaded with exactly those imports
// rewritten: the code under test is the file itself, not a copy of its logic.
const SOURCE = new URL('../app/api/bridge/route.ts', import.meta.url)
const NEXT_IMPORT = "import { NextResponse } from 'next/server'"
const ETAG_IMPORT = "import { jsonWithEtag } from '@/lib/etag'"
const STUB = `const NextResponse = {
  json: (body, init = {}) => ({ status: init.status ?? 200, body, headers: init.headers ?? {} }),
}
// The ETag helper answers through next/server too: here every answer is whole.
const jsonWithEtag = (_request, payload) => NextResponse.json(payload)`

const sandbox = await fsp.mkdtemp(path.join(os.tmpdir(), 'gamdl-route-'))
process.env.CONFIG_DIR = sandbox
process.env.NODE_ENV = 'test'
after(() => fsp.rm(sandbox, { recursive: true, force: true }))

const source = await fsp.readFile(SOURCE, 'utf-8')
assert.ok(source.includes(NEXT_IMPORT), 'route.ts no longer imports NextResponse as expected')
assert.ok(source.includes(ETAG_IMPORT), 'route.ts no longer imports jsonWithEtag as expected')
const root = pathToFileURL(path.resolve(import.meta.dirname, '..')).href
const patched = path.join(sandbox, 'route.ts')
await fsp.writeFile(path.join(sandbox, 'package.json'), '{"type":"module"}', 'utf-8')
await fsp.writeFile(
  patched,
  source
    .replace(NEXT_IMPORT, STUB)
    .replace(ETAG_IMPORT, '')
    // The same module files the tests below import, so both see one state.
    .replace(/from '@\/lib\/([^']+)'/g, (_, file) => `from '${root}/lib/${file}.ts'`),
  'utf-8',
)
assert.ok(!(await fsp.readFile(patched, 'utf-8')).includes("'@/"), 'an alias import was left')

interface Answer {
  status: number
  body: Record<string, unknown>
}
const route: {
  GET(request: Request): Promise<Answer>
  POST(request: Request): Promise<Answer>
} = await import(pathToFileURL(patched).href)
const { APPLY_INTERRUPTED } = await import('../lib/bridge/engine.ts')
const { AUTO_ERROR } = await import('../lib/bridge/options.ts')
const { saveAi } = await import('../lib/bridge/ai.ts')
const { readCredentials, readMemory, readState, saveCredentials, saveMemory, saveState } =
  await import('../lib/bridge/storage.ts')
beforeEach(() => fsp.rm(path.join(sandbox, 'bridge'), { recursive: true, force: true }))

const post = (body: unknown) =>
  route.POST(
    new Request('http://localhost/api/bridge', {
      method: 'POST',
      body: typeof body === 'string' ? body : JSON.stringify(body),
    }),
  )
const get = (query = '') => route.GET(new Request(`http://localhost/api/bridge${query}`))
const pairOf = (extra: Partial<Pair> = {}): Pair => ({
  id: 'pair',
  name: 'Mix',
  source: 'apple',
  sourceId: 'source',
  destinationId: 'destination',
  sourceName: 'Mix',
  destinationName: 'Mix',
  mode: 'add',
  interval: 3600,
  enabled: true,
  auto: 'all',
  checkedAt: new Date().toISOString(),
  ...extra,
})
const planOf = (extra: Partial<Plan> = {}): Plan => ({
  id: 'plan',
  pairId: 'pair',
  createdAt: new Date().toISOString(),
  sourceHash: '',
  destinationHash: '',
  additions: [],
  removals: [],
  unmatchedDestination: [],
  unchanged: 0,
  state: 'pending',
  ...extra,
})
const saved = async () => {
  const state = await readState()
  return { pair: state.pairs[0], plans: state.plans.map((plan) => plan.id) }
}

test('creating a sync with an automatic setting that is none of the three is refused, and nothing is saved', async () => {
  for (const auto of ['everything', true, 1, '']) {
    const answer = await post({
      action: 'create',
      source: 'apple',
      sourceId: 'a',
      destinationId: 'b',
      auto,
    })
    assert.deepEqual([answer.status, answer.body], [400, { error: AUTO_ERROR }], String(auto))
  }
  assert.deepEqual((await readState()).pairs, [])
})

test('saving options with an automatic setting that is none of the three is refused, and nothing is saved', async () => {
  await saveState({ pairs: [pairOf()], plans: [planOf()], events: [] })
  for (const auto of ['everything', false, 0, '', undefined]) {
    // `undefined` is sent as the string, since JSON drops the key otherwise.
    const answer = await post(
      `{"action":"update","id":"pair","mode":"mirror","auto":${JSON.stringify(auto) ?? '"undefined"'}}`,
    )
    assert.deepEqual([answer.status, answer.body], [400, { error: AUTO_ERROR }], String(auto))
  }
  const { pair, plans } = await saved()
  assert.deepEqual([pair.mode, pair.auto, pair.stale, plans], ['add', 'all', undefined, ['plan']])
})

test('saving options says `cleared` only when the change makes the last check untrue', async () => {
  await saveState({
    pairs: [pairOf({ downloadUrl: 'https://music.apple.com/us/playlist/mix/pl.u-1' })],
    plans: [planOf()],
    events: [],
  })
  // The download is no part of what a check proposes. Automatic applying is
  // left out of the request, and stays as it is.
  let answer = await post({ action: 'update', id: 'pair', download: false })
  assert.deepEqual([answer.status, answer.body], [200, { saved: true, cleared: false }])
  let now = await saved()
  assert.deepEqual(
    [now.pair.auto, now.pair.downloadUrl, now.pair.stale, now.plans],
    ['all', undefined, undefined, ['plan']],
  )
  // The same options again change nothing.
  answer = await post({ action: 'update', id: 'pair', mode: 'add', auto: 'all', eraCheck: true })
  assert.deepEqual(answer.body, { saved: true, cleared: false })
  assert.deepEqual((await saved()).plans, ['plan'])
  // The mode is: the listed changes go, and the sync is marked.
  answer = await post({ action: 'update', id: 'pair', mode: 'mirror' })
  assert.deepEqual([answer.status, answer.body], [200, { saved: true, cleared: true }])
  now = await saved()
  assert.deepEqual(
    [now.pair.mode, now.pair.auto, now.pair.stale, now.plans],
    ['mirror', 'all', 'options', []],
  )
  // `null` turns automatic applying off, which is such a change too.
  await saveState({ pairs: [pairOf()], plans: [planOf()], events: [] })
  answer = await post({ action: 'update', id: 'pair', auto: null })
  assert.deepEqual(answer.body, { saved: true, cleared: true })
  assert.equal((await saved()).pair.auto, undefined)
})

test('the comparison shows a track that was left out on one playlist only', async () => {
  const song = { id: 's', title: 'Song', artist: 'Artist', entryId: 'se1' }
  const copy = { id: 'd', title: 'Song', artist: 'Artist', entryId: 'de1' }
  await saveMemory('pair', { source: [song], destination: [copy], links: {}, verdicts: {} })
  const rows = async () =>
    ((await get('?compare=pair')).body.rows as { state: string }[]).map((row) => row.state)
  await saveState({ pairs: [pairOf()], plans: [], events: [] })
  assert.deepEqual(await rows(), ['same'])
  await saveState({ pairs: [pairOf({ skipped: ['s'] })], plans: [], events: [] })
  assert.deepEqual(await rows(), ['missing', 'extra'])
})

test('the page is told of an interrupted apply as a failed one, and the mark is saved', async () => {
  await saveState({ pairs: [pairOf()], plans: [planOf({ state: 'applying' })], events: [] })
  const answer = await get()
  assert.equal(answer.status, 200)
  const [plan] = answer.body.plans as Plan[]
  assert.deepEqual([plan.state, plan.error], ['failed', APPLY_INTERRUPTED])
  assert.deepEqual(answer.body.connections, { apple: false, youtube: false })
  assert.equal((await readState()).plans[0].state, 'failed')
})

test('a request that names no sync, or one that does not exist, is refused with a reason', async () => {
  await saveState({ pairs: [pairOf()], plans: [planOf()], events: [] })
  for (const id of [undefined, 7, ['pair'], 'gone', '../pair']) {
    for (const action of ['update', 'toggle', 'remove']) {
      const answer = await post({ action, id, mode: 'mirror' })
      assert.deepEqual(
        [answer.status, answer.body],
        [400, { error: 'That sync no longer exists. Reload the page.' }],
        `${action} ${JSON.stringify(id)}`,
      )
    }
    // A plan is named by its id as well: one that is not a waiting plan is refused.
    for (const action of ['apply', 'accept', 'skip', 'resolve']) {
      const answer = await post({ action, id, sourceId: 's', targetId: 't' })
      assert.equal(answer.status, 400, `${action} ${JSON.stringify(id)}`)
      assert.match(String(answer.body.error), /out of date/, `${action} ${JSON.stringify(id)}`)
    }
  }
  const { pair, plans } = await saved()
  assert.deepEqual([pair.mode, pair.enabled, plans], ['add', true, ['plan']])
  // A body that is not an action at all.
  assert.equal((await post('[]')).status, 400)
  assert.equal((await post({ action: 'nothing' })).status, 400)
})

// --- Round 14: one test for each action, of what it saves ------------------------

const track = (id: string, title = 'Song') => ({ id, title, artist: 'Artist' })
/** Two flagged additions of one track that were given different recordings. */
const flagged = (target: string) => ({
  source: track('s'),
  target: track(target),
  candidates: [track(target)],
  verdict: { status: 'suspect' as const, by: 'rules' as const, issues: ['Compilation'] },
})

test('accept keeps the recording of the row it names, and skip leaves the track out', async () => {
  const waiting = () =>
    saveState({
      pairs: [pairOf()],
      plans: [planOf({ additions: [flagged('d1'), flagged('d2')] })],
      events: [],
    })
  await waiting()
  let answer = await post({ action: 'accept', id: 'plan', sourceId: 's', index: 1 })
  assert.equal(answer.status, 200)
  let { pair } = await saved()
  assert.deepEqual([pair.accepted, pair.skipped], [['d2'], undefined])
  // Without a row, the first one of the track. An index that is no number is not one.
  await waiting()
  await post({ action: 'accept', id: 'plan', sourceId: 's', index: '1' })
  assert.deepEqual((await saved()).pair.accepted, ['d1'])
  await waiting()
  answer = await post({ action: 'skip', id: 'plan', sourceId: 's', index: 0 })
  assert.deepEqual([answer.status, answer.body.additions], [200, []])
  pair = (await saved()).pair
  assert.deepEqual([pair.accepted, pair.skipped], [undefined, ['s']])
})

test('a new sync only adds tracks unless it is asked to mirror', async (t) => {
  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request) =>
    String(input instanceof Request ? input.url : input).includes('googleapis')
      ? Response.json({ items: [{ id: 'yt', snippet: { title: 'To' } }] })
      : Response.json({ data: [{ id: 'p.a', attributes: { name: 'From', canEdit: true } }] }),
  )
  await saveCredentials({
    apple: { developerToken: 'developer', userToken: 'user', storefront: 'us' },
    youtube: { accessToken: 'access', expiresAt: Date.now() + 3_600_000 },
  })
  const wanted = { action: 'create', source: 'apple', sourceId: 'p.a', destinationId: 'yt' }
  for (const [mode, expected] of [
    [undefined, 'add'],
    ['everything', 'add'],
    ['mirror', 'mirror'],
  ]) {
    await saveState({ pairs: [], plans: [], events: [] })
    const answer = await post({ ...wanted, mode })
    const { pair } = await saved()
    assert.deepEqual([answer.status, answer.body], [201, { created: true, id: pair.id }])
    assert.deepEqual(
      [pair.mode, pair.auto, pair.enabled, pair.eraCheck, pair.sourceName, pair.destinationName],
      [expected, undefined, true, true, 'From', 'To'],
    )
  }
  // The same two playlists again: refused, and nothing is added.
  assert.equal((await post(wanted)).status, 400)
  assert.equal((await readState()).pairs.length, 1)
})

test('removing a sync removes its changes and its memory, and those of no other', async () => {
  await saveState({
    pairs: [pairOf(), pairOf({ id: 'other' })],
    plans: [planOf(), planOf({ id: 'theirs', pairId: 'other' })],
    events: [],
  })
  const memory = { source: [], destination: [], links: { a: 'b' }, verdicts: {} }
  await saveMemory('pair', memory)
  await saveMemory('other', memory)
  assert.deepEqual((await post({ action: 'remove', id: 'pair' })).body, { saved: true })
  const state = await readState()
  assert.deepEqual(
    [state.pairs.map((item) => item.id), state.plans.map((item) => item.id)],
    [['other'], ['theirs']],
  )
  assert.deepEqual((await readMemory('pair')).links, {})
  assert.deepEqual((await readMemory('other')).links, { a: 'b' })
  // Pausing keeps both.
  await post({ action: 'toggle', id: 'other' })
  assert.deepEqual([(await saved()).pair.enabled, (await saved()).plans], [false, ['theirs']])
})

test('each Forget switch forgets its own decisions only', async () => {
  const remembering = { skipped: ['s'], accepted: ['d'] }
  for (const [sent, left] of [
    [{ clearSkipped: true }, [undefined, ['d']]],
    [{ clearAccepted: true }, [['s'], undefined]],
    [{ clearSkipped: 'yes', clearAccepted: 1 }, [['s'], ['d']]],
  ]) {
    await saveState({ pairs: [pairOf(remembering)], plans: [planOf()], events: [] })
    await post({ action: 'update', id: 'pair', ...sent })
    const { pair } = await saved()
    assert.deepEqual([pair.skipped, pair.accepted], left, JSON.stringify(sent))
  }
})

test('a replacement needs the recording to use, and a decision needs a track', async () => {
  await saveState({ pairs: [pairOf()], plans: [planOf()], events: [] })
  for (const [body, error] of [
    [{ action: 'repair', issueId: 'i' }, 'Choose a replacement recording.'],
    [{ action: 'repair', targetId: 't' }, 'Choose a replacement recording.'],
    [{ action: 'resolve', sourceId: 's' }, 'Choose a recording.'],
    [{ action: 'accept' }, 'Choose a track.'],
    [{ action: 'keep' }, 'Choose a track.'],
    [{ action: 'search' }, 'Choose a track.'],
  ]) {
    const answer = await post({ id: 'plan', ...(body as object) })
    assert.deepEqual([answer.status, answer.body], [400, { error }], JSON.stringify(body))
  }
})

test('apply says that it was done, with what it counted', async () => {
  await saveState({ pairs: [pairOf()], plans: [planOf()], events: [] })
  const answer = await post({ action: 'apply', id: 'plan' })
  assert.deepEqual(
    [answer.status, answer.body],
    [200, { applied: true, added: 0, removed: 0, left: 0 }],
  )
})

test('an error nobody wrote for a person is logged, and never sent', async (t) => {
  const log = t.mock.method(console, 'error', () => {})
  await fsp.mkdir(path.join(sandbox, 'bridge'), { recursive: true })
  // A state without its lists: reading them throws an error of the runtime.
  await saveState({} as Parameters<typeof saveState>[0])
  const answer = await post({ action: 'toggle', id: 'pair' })
  assert.deepEqual([answer.status, answer.body], [500, {}])
  assert.equal(log.mock.callCount(), 1)
})

// --- Round 15 --------------------------------------------------------------------

/** Both services connected, each with one playlist, answered from memory. */
async function connected(t: TestContext, canEdit = true) {
  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request) =>
    String(input instanceof Request ? input.url : input).includes('googleapis')
      ? Response.json({ items: [{ id: 'yt', snippet: { title: 'To' } }] })
      : Response.json({ data: [{ id: 'p.a', attributes: { name: 'From', canEdit } }] }),
  )
  await saveCredentials({
    apple: { developerToken: 'developer', userToken: 'user', storefront: 'us' },
    youtube: { accessToken: 'access', expiresAt: Date.now() + 3_600_000 },
  })
}

test('two playlists cannot be synced in both directions', async (t) => {
  await connected(t)
  await saveState({ pairs: [], plans: [], events: [] })
  const there = { action: 'create', source: 'apple', sourceId: 'p.a', destinationId: 'yt' }
  assert.equal((await post(there)).status, 201)
  const back = { action: 'create', source: 'youtube', sourceId: 'yt', destinationId: 'p.a' }
  const answer = await post(back)
  assert.equal(answer.status, 400)
  assert.match(String(answer.body.error), /already synced in a way that conflicts/)
  assert.equal((await readState()).pairs.length, 1)
})

test('a playlist that cannot be edited is not one to copy to', async (t) => {
  await connected(t, false)
  await saveState({ pairs: [], plans: [], events: [] })
  const answer = await post({
    action: 'create',
    source: 'youtube',
    sourceId: 'yt',
    destinationId: 'p.a',
  })
  assert.equal(answer.status, 400)
  assert.match(String(answer.body.error), /cannot be edited/)
  assert.deepEqual((await readState()).pairs, [])
})

test('testing the model at a new address never sends the key saved for another', async (t) => {
  await saveAi({ baseUrl: 'https://saved.example/v1', model: 'm', apiKey: 'secret-key' })
  const sent: Array<[string, string | null]> = []
  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request, init?: RequestInit) => {
    sent.push([String(input), new Headers(init?.headers).get('authorization')])
    return Response.json({ data: [{ id: 'm' }] })
  })
  for (const action of ['ai-models', 'ai-test']) {
    await post({ action, baseUrl: 'https://elsewhere.example/v1' })
    await post({ action })
  }
  const keysTo = (host: string) => [
    ...new Set(sent.filter(([url]) => url.includes(host)).map(([, key]) => key)),
  ]
  assert.deepEqual(keysTo('elsewhere.example'), [null])
  assert.deepEqual(keysTo('saved.example'), ['Bearer secret-key'])
})

test('Apple Music is connected only once Apple has accepted the tokens', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => new Response('{}', { status: 401 }))
  const answer = await post({ action: 'connect-apple', developerToken: 'd', userToken: 'u' })
  assert.equal(answer.status, 400)
  assert.equal((await readCredentials()).apple, undefined)
})

test('the bridge hides query parameters on existing download links without changing saved keys', async () => {
  const clean = 'https://music.apple.com/gb/playlist/from/pl.u-1'
  const raw = clean + '?token=test-only#fragment'
  await saveState({ pairs: [pairOf({ downloadUrl: raw })], plans: [], events: [] })
  const answer = await get()
  assert.equal(answer.status, 200)
  assert.equal((answer.body.pairs as Pair[])[0].downloadUrl, clean)
  assert.equal((await readState()).pairs[0].downloadUrl, raw)
})

test('corrupt library rules or model settings block edits without disclosing their contents', async () => {
  const { readRules, saveRules } = await import('../lib/bridge/storage.ts')
  await saveState({ pairs: [], plans: [], events: [] })
  const damaged = '{"apiKey": "sample-private-value"'
  const file = (name: string) => path.join(sandbox, 'bridge', name)
  await fsp.writeFile(file('rules.json'), '[]')
  await fsp.writeFile(file('ai.json'), damaged)
  await assert.rejects(readRules(), /rules.json is invalid/)
  await assert.rejects(saveRules({}), /rules.json is invalid/)
  await assert.rejects(saveAi({}), /ai.json is invalid/)
  const answer = await get()
  assert.ok(answer.status >= 400)
  assert.ok(!JSON.stringify(answer.body).includes('sample-private-value'))
  assert.equal(await fsp.readFile(file('rules.json'), 'utf8'), '[]')
  assert.equal(await fsp.readFile(file('ai.json'), 'utf8'), damaged)
})

test('the id in a comparison request is never used as a path', async () => {
  // A file that such a path would reach, with the shape of a memory.
  await fsp.mkdir(path.join(sandbox, 'bridge'), { recursive: true })
  await fsp.writeFile(
    path.join(sandbox, 'outside.json'),
    JSON.stringify({ source: [track('private')], destination: [], links: {}, verdicts: {} }),
  )
  for (const id of [
    '../outside',
    '../../outside',
    '..%2Foutside',
    '/etc/passwd',
    'a/../../outside',
  ]) {
    const answer = await get(`?compare=${encodeURIComponent(id)}`)
    assert.ok(!JSON.stringify(answer.body).includes('private'), id)
    assert.deepEqual(answer.body.rows, [], id)
  }
})

test('a download uses the address the playlist is already listed under', async (t) => {
  const listed = 'https://music.apple.com/gb/playlist/from/pl.u-1'
  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request) =>
    String(input instanceof Request ? input.url : input).includes('googleapis')
      ? Response.json({ items: [{ id: 'yt', snippet: { title: 'To' } }] })
      : Response.json({
          data: [
            {
              id: 'p.a',
              attributes: { name: 'From', canEdit: true, playParams: { globalId: 'pl.u-1' } },
            },
          ],
        }),
  )
  await saveCredentials({
    apple: { developerToken: 'developer', userToken: 'user', storefront: 'us' },
    youtube: { accessToken: 'access', expiresAt: Date.now() + 3_600_000 },
  })
  await saveState({ pairs: [], plans: [], events: [] })
  const list = path.join(sandbox, 'playlists.txt')
  await fsp.writeFile(list, `${listed}\n`)
  const answer = await post({
    action: 'create',
    source: 'apple',
    sourceId: 'p.a',
    destinationId: 'yt',
    download: true,
  })
  assert.equal(answer.status, 201)
  assert.equal((await saved()).pair.downloadUrl, listed)
  assert.equal((await fsp.readFile(list, 'utf-8')).trim(), listed)
  // Its name is saved under the same address.
  const { readNameCache } = await import('../lib/store.ts')
  assert.deepEqual(await readNameCache(), { [listed]: { name: 'From' } })
  await fsp.rm(list)
})
