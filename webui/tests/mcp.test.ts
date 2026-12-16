import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { Pair, Plan } from '../lib/bridge/types.ts'
import { findIssues, type IssueInput } from '../lib/mcp/issues.ts'
import { handleMessage, type RpcHost } from '../lib/mcp/rpc.ts'
import type { PlaylistView } from '../lib/store.ts'

const host: RpcHost = {
  name: 'gamdl',
  version: '1.0.0',
  instructions: 'Start with get_status.',
  tools: [
    {
      name: 'get_status',
      title: 'Status',
      description: 'Status.',
      inputSchema: { type: 'object', properties: {} },
      annotations: { readOnlyHint: true },
    },
  ],
  call: async (name, args) => ({
    content: [{ type: 'text', text: `${name}:${JSON.stringify(args)}` }],
  }),
}
const rpc = (method: string, params?: unknown, id: number | undefined = 1) =>
  handleMessage({ jsonrpc: '2.0', id, method, params }, host) as Promise<{
    result?: Record<string, unknown>
    error?: { code: number }
  } | null>

test('initialize agrees on a protocol version and offers tools', async () => {
  const known = await rpc('initialize', { protocolVersion: '2025-03-26' })
  assert.equal(known?.result?.protocolVersion, '2025-03-26')
  assert.deepEqual(known?.result?.capabilities, { tools: {} })
  assert.deepEqual(known?.result?.serverInfo, { name: 'gamdl', version: '1.0.0' })
  // A version this server does not know is answered with the newest it does.
  const unknown = await rpc('initialize', { protocolVersion: '2099-01-01' })
  assert.equal(unknown?.result?.protocolVersion, '2025-06-18')
})

test('tools are listed and called', async () => {
  const list = await rpc('tools/list')
  assert.equal((list?.result?.tools as unknown[]).length, 1)
  const called = await rpc('tools/call', { name: 'get_status', arguments: { a: 1 } })
  assert.deepEqual(called?.result?.content, [{ type: 'text', text: 'get_status:{"a":1}' }])
  const missing = await rpc('tools/call', { name: 'nope' })
  assert.equal(missing?.error?.code, -32602)
})

test('notifications get no answer, unknown methods and bad messages get an error', async () => {
  assert.equal(
    await handleMessage({ jsonrpc: '2.0', method: 'notifications/initialized' }, host),
    null,
  )
  assert.equal((await rpc('resources/list'))?.error?.code, -32601)
  assert.deepEqual((await rpc('ping'))?.result, {})
  const bad = (await handleMessage('hello', host)) as { error: { code: number } }
  assert.equal(bad.error.code, -32600)
})

const playlist = (extra: Partial<PlaylistView>): PlaylistView => ({
  url: 'https://music.apple.com/us/playlist/mix/pl.abc',
  name: 'Mix',
  status: 'complete',
  songCount: 3,
  availableCount: 3,
  missingCount: 0,
  lastDownloaded: null,
  startedAt: null,
  failedAt: null,
  lastError: '',
  progress: null,
  playlistFile: null,
  artwork: null,
  ...extra,
})
const pair = (extra: Partial<Pair> = {}): Pair => ({
  id: 'a',
  name: 'Radio',
  source: 'apple',
  sourceId: 'p.1',
  destinationId: 'yt1',
  sourceName: 'Radio',
  destinationName: 'Radio',
  mode: 'mirror',
  interval: 3600,
  enabled: true,
  ...extra,
})
const healthy: IssueInput = {
  playlists: [playlist({})],
  downloaderAlive: true,
  cookies: {
    exists: true,
    activeFile: 'cookies.txt',
    updatedAt: null,
    soonestExpiry: null,
    daysUntilExpiry: 90,
    expired: false,
  },
  pairs: [pair()],
  plans: [],
  connections: { apple: true, youtube: true },
}
const kinds = (input: IssueInput) =>
  findIssues(input).map((issue) => `${issue.kind}/${issue.actor}`)

test('a healthy system has no issues', () => {
  assert.deepEqual(findIssues(healthy), [])
})

test('sign-ins and the downloader are for the person to fix', () => {
  assert.deepEqual(
    kinds({
      ...healthy,
      downloaderAlive: false,
      cookies: { ...healthy.cookies, expired: true },
      connections: { apple: true, youtube: false },
    }),
    ['downloader_offline/user', 'download_signin_expired/user', 'service_not_connected/user'],
  )
  assert.deepEqual(kinds({ ...healthy, cookies: { ...healthy.cookies, exists: false } }), [
    'download_signin_missing/user',
  ])
  assert.deepEqual(kinds({ ...healthy, cookies: { ...healthy.cookies, daysUntilExpiry: 5 } }), [
    'download_signin_expiring/user',
  ])
})

test('failures an agent can retry, and decisions it cannot make', () => {
  const plan = (extra: Partial<Plan>): Plan =>
    ({
      id: 'plan',
      pairId: 'a',
      createdAt: '2026-01-01T00:00:00Z',
      additions: [],
      removals: [],
      unmatchedDestination: [],
      unchanged: 0,
      state: 'pending',
      ...extra,
    }) as Plan
  const song = { id: '1', title: 'Song', artist: 'Artist' }
  assert.deepEqual(
    kinds({
      ...healthy,
      playlists: [playlist({ status: 'failed', lastError: 'Timed out.' })],
      pairs: [pair({ error: 'YouTube Music did not answer.' })],
    }),
    ['download_failed/agent', 'sync_check_failed/agent'],
  )
  assert.deepEqual(
    kinds({ ...healthy, pairs: [pair({ error: 'Disconnect and reconnect YouTube Music.' })] }),
    ['sync_check_failed/user'],
  )
  assert.deepEqual(
    kinds({ ...healthy, plans: [plan({ additions: [{ source: song, candidates: [] }] })] }),
    ['decisions_waiting/user'],
  )
  assert.deepEqual(
    kinds({
      ...healthy,
      plans: [plan({ additions: [{ source: song, target: song, candidates: [] }] })],
    }),
    ['changes_ready/user'],
  )
  assert.deepEqual(kinds({ ...healthy, plans: [plan({ state: 'failed', error: 'Stopped.' })] }), [
    'sync_apply_failed/agent',
  ])
})

test('a download that failed on the sign-in is for the person, not the agent', () => {
  const base = {
    downloaderAlive: true,
    cookies: { exists: true, expired: false },
    connections: { apple: true, youtube: true },
    pairs: [],
    plans: [],
  }
  const playlist = {
    url: 'https://music.apple.com/us/playlist/x/pl.1',
    name: 'X',
    status: 'failed',
  }
  const signIn = findIssues({
    ...base,
    playlists: [{ ...playlist, lastError: 'Apple rejected the sign-in (401).' }],
  } as never)
  const other = findIssues({
    ...base,
    playlists: [{ ...playlist, lastError: 'Timed out.' }],
  } as never)
  assert.equal(signIn[0].actor, 'user')
  assert.equal(other[0].actor, 'agent')
})
