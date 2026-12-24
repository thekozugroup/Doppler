import { after, beforeEach, test } from 'node:test'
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
const { readState, saveMemory, saveState } = await import('../lib/bridge/storage.ts')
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
