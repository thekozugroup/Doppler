import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'

import { RULE_INFO } from '../lib/bridge/rules.ts'
import { fingerprint } from '../lib/bridge/matching.ts'
import type { MusicProvider } from '../lib/bridge/providers.ts'
import type { Pair, Plan, Track } from '../lib/bridge/types.ts'
import {
  checkFailure,
  emptiedNote,
  findIssues,
  forAgent,
  reviewSummary,
  type IssueInput,
} from '../lib/mcp/issues.ts'
import {
  handleMessage,
  PROTOCOL_VERSIONS,
  protocolHeaderProblem,
  type RpcHost,
} from '../lib/mcp/rpc.ts'
import { checkArguments } from '../lib/mcp/validate.ts'
import type { PlaylistView } from '../lib/store.ts'

// The tools read and write the config folder, so they get one of their own.
const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'gamdl-mcp-'))
process.env.CONFIG_DIR = directory
const { callTool, describePlan, listStatus, mergeRules, TOOLS, INSTRUCTIONS } =
  await import('../lib/mcp/tools.ts')
const { locked, readMemory, readRules, readState, saveRules, saveState } =
  await import('../lib/bridge/storage.ts')
const { saveMcpConfig } = await import('../lib/mcp/config.ts')
const { ServiceError } = await import('../lib/bridge/providers.ts')
after(() => fs.rm(directory, { recursive: true, force: true }))

const host: RpcHost = {
  name: 'doppler',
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
  // The title is what a client shows a person; the name stays the identifier.
  assert.deepEqual(known?.result?.serverInfo, {
    name: 'doppler',
    title: 'Doppler',
    version: '1.0.0',
  })
  const titled = (await handleMessage(
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
    { ...host, title: 'Music' },
  )) as { result: { serverInfo: unknown } }
  assert.deepEqual(titled.result.serverInfo, { name: 'doppler', title: 'Music', version: '1.0.0' })
  // A version this server does not know is answered with the newest it does.
  const unknown = await rpc('initialize', { protocolVersion: '2099-01-01' })
  assert.equal(unknown?.result?.protocolVersion, PROTOCOL_VERSIONS[0])
  const newest = await rpc('initialize', { protocolVersion: '2025-11-25' })
  assert.equal(newest?.result?.protocolVersion, '2025-11-25')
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
  downloadAccount: 'signed-in',
  pairs: [pair()],
  plans: [],
  connections: { apple: true, youtube: true },
}
const kinds = (input: IssueInput) =>
  findIssues(input).map((issue) => `${issue.kind}/${issue.actor}`)

test('a healthy system has no issues', () => {
  assert.deepEqual(findIssues(healthy), [])
})

test('the trial tells an owner to start only the trial downloader', () => {
  const original = process.env.DOPPLER_TRIAL
  try {
    process.env.DOPPLER_TRIAL = '1'
    const [issue] = findIssues({ ...healthy, downloaderAlive: false })
    assert.match(issue.next, /\.\/scripts\/trial\.sh up -d gamdl-downloader/)
    assert.doesNotMatch(issue.next, /docker compose/)
  } finally {
    if (original === undefined) delete process.env.DOPPLER_TRIAL
    else process.env.DOPPLER_TRIAL = original
  }
})

test('sign-ins and the downloader are for the person to fix', () => {
  assert.deepEqual(
    kinds({
      ...healthy,
      downloaderAlive: false,
      downloadAccount: 'expired',
      connections: { apple: true, youtube: false },
    }),
    ['downloader_offline/user', 'download_signin_expired/user', 'service_not_connected/user'],
  )
  assert.deepEqual(kinds({ ...healthy, downloadAccount: 'required' }), [
    'download_signin_missing/user',
  ])
  assert.deepEqual(kinds({ ...healthy, downloadAccount: 'unavailable' }), [
    'download_signin_unavailable/user',
  ])
  // Someone who only syncs has no use for it.
  const none = 'required'
  assert.deepEqual(kinds({ ...healthy, playlists: [], downloadAccount: none }), [])
  assert.deepEqual(kinds({ ...healthy, playlists: [], pairs: [], downloadAccount: none }), [
    'download_signin_missing/user',
  ])
  const lastError = 'The installed gamdl cannot be used with this version.'
  assert.deepEqual(kinds({ ...healthy, playlists: [playlist({ status: 'failed', lastError })] }), [
    'download_failed/user',
  ])
})

test('the name of a playlist is not read as the reason of a failure', async () => {
  const { downloadFailure } = await import('../lib/mcp/issues.ts')
  for (const name of ['Cookies & Cream', '401', 'Disk is full'])
    assert.match(
      downloadFailure(
        `The playlist file could not get its new name, because the file of “${name}” still has it. That playlist shows what is wrong.`,
      ).next,
      /Solve that one first/,
    )
})

test('every sentence of the downloader is given to who can act on it', async () => {
  const source = (
    await Promise.all(
      ['daemon', 'account'].map((name) =>
        fs.readFile(new URL(`../../downloader/gamdl_sync/${name}.py`, import.meta.url), 'utf8'),
      ),
    )
  )
    .join('\n')
    .replace(/"\s*\n\s*"/g, '')
  const again = /^Call check_downloads for this url to try again/
  const wait = /^Wait an hour, then call/
  const why = /^Call read_log with `contains` set to “error”/
  const renew = /^Ask the person to sign in again/
  const pass = /^Pass this on to the person/
  const sentences: [string, 'agent' | 'user', RegExp][] = [
    ['The installed gamdl cannot be used with this version.', 'user', pass],
    ['The Apple Account is busy.', 'agent', /^Wait for/],
    ['The downloader is busy.', 'agent', /^Wait for/],
    ['The playlist file is incomplete.', 'user', pass],
    ['The download ended without a complete result.', 'agent', again],
    ['This quality is unavailable.', 'user', pass],
    ['Doppler could not index', 'user', pass],
    ['Doppler cannot access the private Apple session.', 'user', pass],
    ['No playable files were found.', 'user', pass],
    ['Apple refused some tracks in this audio quality.', 'user', pass],
    ['Sign in to Apple Music again', 'user', renew],
    ['Apple rejected the sign-in (401).', 'user', renew],
    ['Apple refused the request (403).', 'user', pass],
    ['Apple could not find that playlist.', 'user', pass],
    ['Apple is limiting requests (429).', 'agent', wait],
    ['This Apple Music account does not have an active subscription.', 'user', pass],
    ['The downloader is not allowed to write to the music or playlist folder.', 'user', pass],
    ['A folder the downloader needs does not exist.', 'user', pass],
    ['The disk is full.', 'user', pass],
    ['The playlist file could not get its new name', 'agent', /Solve that one first/],
    ['The download stopped with an error.', 'agent', why],
    ['The download stood still for 15 minutes', 'agent', again],
    ['The download took longer than 6 hours', 'agent', again],
    ['The system ended the download, usually because the memory was full.', 'user', pass],
    ['Apple lists no supported tracks in this playlist.', 'user', pass],
    ['Apple Music could not be reached.', 'agent', again],
    ['Apple Music answered with a server error.', 'agent', again],
    ['The download stopped with an unexpected error.', 'agent', why],
    ['The download finished, but no playlist file was written.', 'agent', again],
  ]
  const found = [...source.matchAll(/"([^"\n]{12,})"/g)]
    .map((match) => match[1].trim())
    .filter((text) => /^(The|This|A|Apple|Doppler|No playable|Sign in) .*\.$/.test(text))
  for (const text of found)
    assert.ok(
      sentences.some(([start]) => text.startsWith(start)),
      `not in the list: ${text}`,
    )
  for (const [start, actor, next] of sentences) {
    const lastError = found.find((text) => text.startsWith(start))
    assert.ok(lastError, `no longer said: ${start}`)
    const [issue] = findIssues({
      ...healthy,
      playlists: [playlist({ status: 'failed', lastError })],
    })
    assert.deepEqual([issue.kind, issue.actor], ['download_failed', actor], start)
    assert.match(issue.next, next)
  }
})

test('a download that was cut short says why, and not that tracks are missing at Apple', () => {
  const cut = { status: 'partial', missingCount: 3 } as const
  const lastError = 'Sign in to Apple Music again in Settings to resume downloads.'
  const [issue, ...more] = findIssues({ ...healthy, playlists: [playlist({ ...cut, lastError })] })
  assert.deepEqual(more, [])
  assert.deepEqual(
    [issue.kind, issue.severity, issue.actor],
    ['download_failed', 'warning', 'user'],
  )
  assert.match(issue.message, /is incomplete: Sign in to Apple Music again/)
  assert.match(issue.message, / Apple Music does not offer 3 more\.$/)
  // The count of tracks is not the code of an answer.
  const reason = (text: string) =>
    findIssues({ ...healthy, playlists: [playlist({ status: 'partial', lastError: text })] })[0]
  assert.equal(reason('2 of 403 tracks failed. Apple Music could not be reached.').actor, 'agent')
  assert.match(reason('1 of 429 tracks failed. This quality is unavailable.').next, /^Pass this on/)
  assert.match(reason('5 of 5 tracks failed. The activity log says why.').next, /^Call read_log/)
  assert.deepEqual(
    kinds({ ...healthy, playlists: [playlist({ ...cut, missingCount: 0, lastError })] }),
    ['download_failed/user'],
  )
  assert.deepEqual(kinds({ ...healthy, playlists: [playlist(cut)] }), ['tracks_missing/user'])
})

test('a check that needs something at the machine is for the person', () => {
  for (const error of [
    'The YouTube Music sign-in could not be renewed, because GOOGLE_CLIENT_ID or GOOGLE_CLIENT_SECRET is not set. Set both in .env, run docker compose up -d, then select Check now.',
    'The settings could not be saved. Check the folder’s permissions.',
    'The disk is full. Free some space, then try again.',
  ])
    assert.deepEqual(
      kinds({ ...healthy, pairs: [pair({ error })] }),
      ['sync_check_failed/user'],
      error,
    )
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
  const ready = {
    ...healthy,
    plans: [plan({ additions: [{ source: song, target: song, candidates: [] }] })],
  }
  const checked = Date.parse('2026-01-01T00:00:00Z')
  assert.deepEqual(kinds({ ...ready, now: checked + 30 * 60_000 }), ['changes_ready/user'])
  // A check older than apply_changes accepts is not ready: the step is a new check.
  const [old] = findIssues({ ...ready, now: checked + 30 * 60_000 + 1 })
  assert.deepEqual(
    [old.kind, old.actor, old.message, old.next],
    [
      'changes_outdated',
      'agent',
      '“Radio” has 1 change, checked more than 30 minutes ago.',
      'Call check_sync, then show the person the new list.',
    ],
  )
  // A track to decide is decided on the list as it is: decide takes a check of any age.
  assert.deepEqual(
    kinds({
      ...healthy,
      now: checked + 31 * 60_000,
      plans: [plan({ additions: [{ source: song, candidates: [] }] })],
    }),
    ['decisions_waiting/user'],
  )
  assert.deepEqual(kinds({ ...healthy, plans: [plan({ state: 'failed', error: 'Stopped.' })] }), [
    'sync_apply_failed/agent',
  ])
  // A step that would fail again is not proposed; a track name is not the reason.
  const applying = (error: string) => {
    const [issue] = findIssues({ ...healthy, plans: [plan({ state: 'failed', error })] })
    return `${issue.actor}: ${issue.next}`
  }
  assert.match(
    applying('Stopped at the first change. YouTube Music has reached its daily request limit.'),
    /^agent: Wait for the allowance to reset at midnight Pacific time/,
  )
  assert.match(
    applying('Stopped at the first change. Your session expired. Reconnect it in Settings.'),
    /^user: Ask the person to reconnect/,
  )
  assert.match(
    applying('“Reconnect” was not added, because it is gone. Stopped at the next change.'),
    /^agent: Call check_sync for this synced playlist to read both playlists again/,
  )
})

test('a download that failed on the sign-in is for the person, not the agent', () => {
  const base = {
    downloaderAlive: true,
    downloadAccount: 'signed-in',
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

// --- Protocol strictness ---------------------------------------------------

test('a message without jsonrpc 2.0, or with an id that is not a string or number, is invalid', async () => {
  type Failure = { id: unknown; error: { code: number; message: string } }
  const missing = (await handleMessage({ id: 1, method: 'ping' }, host)) as Failure
  assert.equal(missing.error.code, -32600)
  assert.equal(missing.id, 1)
  const wrong = (await handleMessage({ jsonrpc: '1.0', id: 1, method: 'ping' }, host)) as Failure
  assert.equal(wrong.error.code, -32600)
  for (const id of [{ a: 1 }, [1], true, null]) {
    const bad = (await handleMessage({ jsonrpc: '2.0', id, method: 'ping' }, host)) as Failure
    assert.equal(bad.error.code, -32600, JSON.stringify(id))
    assert.equal(bad.id, null)
  }
  // A notification without jsonrpc is still a bad message, and says so.
  const note = (await handleMessage({ method: 'notifications/initialized' }, host)) as Failure
  assert.equal(note.error.code, -32600)
  const text = (await handleMessage({ jsonrpc: '2.0', id: 'a', method: 'ping' }, host)) as {
    id: unknown
  }
  assert.equal(text.id, 'a')
})

test('the MCP-Protocol-Version header must name a revision this server speaks', () => {
  assert.equal(protocolHeaderProblem(null), null)
  for (const version of PROTOCOL_VERSIONS) assert.equal(protocolHeaderProblem(version), null)
  assert.match(protocolHeaderProblem('2099-01-01') || '', /Unsupported MCP-Protocol-Version/)
  assert.match(protocolHeaderProblem('') || '', /Unsupported/)
})

// --- Who can act on a failed check ------------------------------------------

test('a spent daily allowance is not a reason to reconnect', () => {
  // The sentences lib/bridge/providers.ts writes.
  const limit =
    'YouTube Music’s daily request limit was reached. It resets at midnight Pacific time. Select Check now after that.'
  const searches =
    'YouTube Music’s daily search allowance is used up. Searches start again after midnight Pacific time. Tracks already matched are not affected.'
  for (const error of [limit, searches]) {
    const found = checkFailure(error)
    // Waiting and checking again are both things the agent does itself.
    assert.equal(found.actor, 'agent')
    assert.match(found.next, /midnight Pacific time, then call check_sync/)
    assert.doesNotMatch(found.next, /reconnect/i)
  }
  const [issue] = findIssues({ ...healthy, pairs: [pair({ error: limit })] })
  assert.equal(issue.kind, 'sync_check_failed')
  assert.equal(issue.actor, 'agent')
  assert.doesNotMatch(issue.next, /reconnect/i)
})

test('a refused or lapsed connection is for the person, anything else can be retried', () => {
  for (const error of [
    'YouTube Music refused access. Disconnect and reconnect it in Settings, and allow the playlist permissions it asks for.',
    'The YouTube Music session expired. Disconnect and reconnect YouTube Music.',
    'Google did not provide a session. Reconnect YouTube Music.',
    'Connect YouTube Music first.',
    'Connect Apple Music first.',
  ]) {
    assert.equal(checkFailure(error).actor, 'user', error)
    assert.match(checkFailure(error).next, /reconnect/, error)
  }
  for (const error of [
    'YouTube Music could not be reached. Check the internet connection of the machine that runs the web UI, then try again.',
    'Apple Music sent an incomplete playlist. No changes were sent. Select Check now again later.',
  ])
    assert.equal(checkFailure(error).actor, 'agent', error)
})

test('messages name tools, not buttons of the web UI', () => {
  assert.equal(
    forAgent('Wait a few minutes, then select Check now. Select Check now again later.'),
    'Wait a few minutes, then call check_sync. Call check_sync again later.',
  )
  assert.equal(
    forAgent('Remove the old track yourself in YouTube Music, then select Check now.'),
    'Ask the person to remove the old track in YouTube Music, then call check_sync. It is not listed again: tell the person now.',
  )
  assert.equal(
    forAgent('That sync no longer exists. Reload the page.'),
    'That sync no longer exists. Call list_playlists.',
  )
  const failed = 'Apple Music sent an incomplete playlist. Select Check now again later.'
  const stopped = { ...planOf({ state: 'failed', error: failed }) }
  const messages = [
    ...findIssues({ ...healthy, pairs: [pair({ error: failed })] }),
    ...findIssues({ ...healthy, plans: [stopped] }),
    ...findIssues({ ...healthy, playlists: [playlist({ status: 'failed', lastError: failed })] }),
  ].map((issue) => issue.message)
  assert.equal(messages.length, 3)
  for (const message of messages) {
    assert.match(message, /Call check_sync again later/)
    assert.doesNotMatch(message, /Check now/)
  }
  const described = describePlan(pair(), planOf({ blocked: failed, error: failed }))
  assert.doesNotMatch(JSON.stringify(described), /Check now/)
})

// --- One count for the same plan --------------------------------------------

const song = (id: string) => ({ id, title: `Song ${id}`, artist: 'Artist' })
function planOf(extra: Partial<Plan> = {}): Plan {
  return {
    id: 'plan',
    pairId: 'a',
    createdAt: new Date().toISOString(),
    sourceHash: '',
    destinationHash: '',
    additions: [],
    removals: [],
    unmatchedDestination: [],
    unchanged: 0,
    state: 'pending',
    ...extra,
  }
}
const mixed = planOf({
  additions: [
    { source: song('1'), target: song('t1'), candidates: [song('t1'), song('t2')] },
    { source: song('2'), candidates: [] },
  ],
  removals: [song('r1')],
  issues: [{ id: 'i1', side: 'destination', kind: 'unavailable', position: 0, candidates: [] }],
})

test('list_playlists and get_status count the changes of a plan the same way', () => {
  assert.equal(reviewSummary(mixed), '4 changes, 2 need a decision')
  assert.equal(reviewSummary(planOf({ removals: [song('r')] })), '1 change, none need a decision')
  assert.equal(reviewSummary(planOf()), '')
  const [issue] = findIssues({ ...healthy, plans: [mixed] })
  assert.equal(issue.message, '“Radio” has 4 changes, 2 need a decision.')
  const entry = { key: 'pair:a', href: '', name: 'Radio', pair: pair(), plan: mixed }
  assert.equal(listStatus(entry, false), '4 changes, 2 need a decision')
  // Other statuses are left as they are.
  assert.equal(
    listStatus({ ...entry, plan: undefined, pair: pair({ error: 'x' }) }, false),
    'Last check failed',
  )
})

test('the next step says when the agent is not allowed to decide or apply', () => {
  const ready = planOf({ removals: [song('r')] })
  for (const plan of [mixed, ready]) {
    const [off] = findIssues({ ...healthy, plans: [plan], writes: false })
    assert.match(off.next, /\(needs the switch under Settings → Agents\)\.$/)
    const [on] = findIssues({ ...healthy, plans: [plan], writes: true })
    assert.doesNotMatch(on.next, /switch/)
  }
})

// --- Arguments ---------------------------------------------------------------

const errorOf = async (name: string, args: Record<string, unknown>) => {
  const result = await callTool(name, args)
  assert.equal(result.isError, true, `${name} ${JSON.stringify(args)}`)
  return result.content[0].text
}

test('arguments that do not fit the schema are refused by name', async () => {
  assert.match(await errorOf('get_decisions', {}), /Missing required argument: pair_id/)
  assert.match(await errorOf('get_decisions', { pair_id: 7 }), /pair_id must be a string/)
  assert.match(
    await errorOf('read_log', { lines: 'abc' }),
    /lines must be an integer, not a string/,
  )
  assert.match(
    await errorOf('read_log', { lines: 1.5 }),
    /lines must be an integer, not a fraction\./,
  )
  assert.match(await errorOf('read_log', { lines: 0 }), /lines must be between 1 and 400/)
  assert.match(await errorOf('read_log', { lines: 401 }), /lines must be between 1 and 400/)
  // A range with one end names that end.
  const atLeast = { type: 'object', properties: { n: { type: 'integer', minimum: 1 } } }
  assert.equal(checkArguments(atLeast, { n: 0 }), 'n must be 1 or more.')
  const atMost = { type: 'object', properties: { n: { type: 'integer', maximum: 9 } } }
  assert.equal(checkArguments(atMost, { n: 10 }), 'n must be 9 or less.')
  assert.match(
    await errorOf('get_status', { verbose: true }),
    /Unknown argument: verbose.*no arguments/,
  )
  assert.match(
    await errorOf('read_log', { line: 5 }),
    /Unknown argument: line\. This takes: lines, contains/,
  )
  assert.match(
    await errorOf('search_service', { service: 'spotify', query: 'x' }),
    /service must be one of: apple_music, youtube_music/,
  )
  assert.match(
    await errorOf('decide', { plan_id: 'p', decision: 'delete', approved_by_user: true }),
    /decision must be one of: choose_recording/,
  )
  assert.match(
    await errorOf('set_rules', { approved_by_user: true }),
    /Missing required argument: rules/,
  )
  assert.match(
    await errorOf('set_rules', { rules: { flag: { livee: true } }, approved_by_user: true }),
    /Unknown argument: rules\.flag\.livee/,
  )
  assert.match(
    await errorOf('set_rules', { rules: { flag: { live: 'yes' } }, approved_by_user: true }),
    /rules\.flag\.live must be a boolean/,
  )
  assert.match(
    await errorOf('set_rules', { rules: { blocked: ['a', 3] }, approved_by_user: true }),
    /rules\.blocked\[1\] must be a string/,
  )
  assert.match(
    await errorOf('set_rules', { rules: { yearFrom: '1990' }, approved_by_user: true }),
    /rules\.yearFrom must be an integer or null, not a string\./,
  )
  // A number that is not whole is called what it is.
  assert.match(
    await errorOf('set_rules', { rules: { yearFrom: 1990.5 }, approved_by_user: true }),
    /rules\.yearFrom must be an integer or null, not a fraction\. Nothing was done\.$/,
  )
})

test('a missing approval is answered by the tool, with what to do', async () => {
  assert.match(await errorOf('apply_changes', { plan_id: 'p' }), /Not done\. Show the person/)
  assert.match(
    await errorOf('decide', { plan_id: 'p', decision: 'skip_track', approved_by_user: false }),
    /Not done\. Show the person/,
  )
  assert.equal(checkArguments({ type: 'object', properties: {} }, {}), null)
})

// --- Library rules ------------------------------------------------------------

test('set_rules changes only what it is given', async () => {
  await saveRules({
    flag: { live: true, remix: true, clean: true },
    yearFrom: 1980,
    yearTo: 1999,
    blocked: ['karaoke'],
    custom: ['No radio edits.'],
  })
  const before = await readRules()
  await saveState({ pairs: [pair()], plans: [mixed], events: [] })

  // Refused while agents may not make changes, and nothing is saved.
  await saveMcpConfig({ writes: false })
  const change = { rules: { flag: { live: false }, yearTo: null }, approved_by_user: true }
  assert.match(await errorOf('set_rules', change), /Agents are not allowed to make changes/)
  assert.deepEqual(await readRules(), before)

  await saveMcpConfig({ writes: true })
  const result = await callTool('set_rules', change)
  assert.notEqual(result.isError, true)
  const after = await readRules()
  assert.equal(after.flag.live, false)
  assert.equal(after.yearTo, undefined)
  // Everything the call left out is as the person set it.
  assert.deepEqual({ ...after.flag, live: true }, before.flag)
  assert.equal(after.yearFrom, 1980)
  assert.deepEqual(after.blocked, ['karaoke'])
  assert.deepEqual(after.custom, ['No radio edits.'])

  // A call that names nothing to change is refused, and the pending changes stay.
  await saveState({ pairs: [pair()], plans: [mixed], events: [] })
  for (const rules of [{}, { flag: {} }]) {
    assert.equal(
      await errorOf('set_rules', { rules, approved_by_user: true }),
      'rules holds nothing to change. Nothing was done.',
    )
    assert.deepEqual(await readRules(), after)
    assert.equal((await readState()).plans.length, 1)
  }

  // A list that is given replaces the saved list.
  await callTool('set_rules', { rules: { blocked: [] }, approved_by_user: true })
  assert.deepEqual((await readRules()).blocked, [])
  assert.deepEqual((await readRules()).custom, ['No radio edits.'])
})

test('mergeRules lays a partial change over the saved rules', async () => {
  const current = await readRules()
  assert.deepEqual(mergeRules(current, {}), current)
  assert.deepEqual(mergeRules(current, 'nonsense'), current)
  const merged = mergeRules(current, {
    flag: { cover: !current.flag.cover },
  }) as unknown as typeof current
  assert.equal(merged.flag.cover, !current.flag.cover)
  assert.equal(merged.flag.remix, current.flag.remix)
})

test('the set_rules schema names every kind of recording, and the instructions name the tool', () => {
  const tool = TOOLS.find((item) => item.name === 'set_rules')
  const rules = (tool?.inputSchema.properties as Record<string, Record<string, unknown>>).rules
  const flag = (rules.properties as Record<string, Record<string, unknown>>).flag
  assert.deepEqual(
    Object.keys(flag.properties as object),
    RULE_INFO.map((rule) => rule.id),
  )
  assert.equal(Object.keys(flag.properties as object).length, 10)
  assert.equal(flag.additionalProperties, false)
  assert.match(
    tool?.description || '',
    /everything left out, each kind under `flag` included, stays as it is/,
  )
  assert.match(INSTRUCTIONS, /decide, apply_changes and set_rules/)
})

// --- What tools say and return ---------------------------------------------

test('every id argument says where the id comes from, and searches are marked open-world', () => {
  for (const tool of TOOLS) {
    const properties = tool.inputSchema.properties as Record<string, { description?: string }>
    for (const [key, schema] of Object.entries(properties))
      if (/_id$|^query$|^url$/.test(key))
        assert.ok(schema.description, `${tool.name}.${key} has no description`)
  }
  for (const name of ['find_replacements', 'search_recordings', 'search_service']) {
    const tool = TOOLS.find((item) => item.name === name)
    assert.equal(tool?.annotations.openWorldHint, true, name)
    assert.match(tool?.description || '', /100/, name)
  }
})

test('a plan is described once per fact, and tool output is compact JSON', async () => {
  const described = describePlan(pair(), mixed)
  const [first, second] = described.additions
  assert.equal(first.source_id, '1')
  assert.equal(first.track.id, undefined)
  assert.equal(first.matched_target_id, 't1')
  assert.equal('matched_recording' in first, false)
  assert.deepEqual(
    first.candidates.map((item) => item?.id),
    ['t1', 't2'],
  )
  assert.equal(second.matched_target_id, undefined)
  assert.equal(second.needs_decision, true)
  // A matched recording that is not among the candidates is still listed.
  const alone = describePlan(
    pair(),
    planOf({ additions: [{ source: song('1'), target: song('t9'), candidates: [song('t2')] }] }),
  ).additions[0]
  assert.deepEqual(
    alone.candidates.map((item) => item?.id),
    ['t9', 't2'],
  )
  // Decisions hold only values of `decide`; tools are listed apart.
  const [problem] = described.problems
  assert.deepEqual(problem.decisions, ['keep_entry'])
  assert.deepEqual(problem.tools, ['find_replacements'])
  assert.equal(problem.position, 1)
  assert.equal(described.copy_from_service, 'Apple Music')
  assert.equal(described.copy_to_service, 'YouTube Music')

  await saveState({ pairs: [pair()], plans: [mixed], events: [] })
  const result = await callTool('get_decisions', { pair_id: 'a' })
  assert.notEqual(result.isError, true)
  const text = result.content[0].text
  assert.doesNotMatch(text, /\n/)
  assert.equal(text, JSON.stringify(JSON.parse(text)))
  assert.equal(JSON.parse(text).plan_id, 'plan')
})

test('an agent gets a fixed number of searches an hour', async () => {
  const { searchAllowed, SEARCHES_PER_HOUR } = await import('../lib/mcp/tools.ts')
  const start = Date.now() + 10 * 3_600_000
  for (let made = 0; made < SEARCHES_PER_HOUR; made++) assert.equal(searchAllowed(start), null)
  const refusal = searchAllowed(start + 60_000)
  assert.equal(refusal?.isError, true)
  assert.match(refusal!.content[0].text, /Try again in \d+ minutes/)
  assert.equal(searchAllowed(start + 3_600_001), null)
})

// --- Removals Apple Music does not let an app make ----------------------------

const BLOCKED =
  'Apple Music does not let apps remove playlist tracks. Remove the listed tracks in Apple Music, then select Check now, or change this sync to additions only.'
const toApple = pair({ source: 'youtube' })
const addAndByHand = planOf({
  additions: [{ source: song('1'), target: song('t1'), candidates: [song('t1')] }],
  removals: [song('r1'), song('r2')],
  blocked: BLOCKED,
})
const onlyByHand = planOf({ removals: [song('r1'), song('r2')], blocked: BLOCKED })

test('a plan says which removals the person has to make, and apply_changes says what is left', async () => {
  const { describeApplied, REMOVALS_BY_HAND } = await import('../lib/mcp/tools.ts')
  const described = describePlan(toApple, addAndByHand)
  assert.equal(described.can_apply, true)
  assert.deepEqual(described.notes, [REMOVALS_BY_HAND])
  assert.deepEqual(
    described.removals.map((item) => item.by_hand),
    [true, true],
  )
  // A service that can remove says nothing of the kind.
  const plain = describePlan(pair(), planOf({ removals: [song('r1')] }))
  assert.deepEqual(plain.notes, [])
  assert.equal(plain.removals[0].by_hand, undefined)

  // After the additions are applied the removals wait under a new plan_id.
  await saveState({ pairs: [toApple], plans: [{ ...onlyByHand, id: 'rest' }], events: [] })
  assert.deepEqual(await describeApplied({ added: 1, removed: 0, left: 2 }, 'a'), {
    applied: true,
    added: 1,
    removed: 0,
    changes_left: 2,
    problems_left: 0,
    removals_by_hand: 2,
    pair_id: 'a',
    plan_id: 'rest',
    next: 'Ask the person to remove the tracks listed under removals in get_decisions in Apple Music, then call check_sync.',
  })
  const done = await describeApplied({ added: 1, removed: 1, left: 0 }, 'a')
  assert.equal(done.changes_left, 0)
  assert.equal(done.plan_id, undefined)
  assert.equal(done.next, undefined)
  const apply = TOOLS.find((tool) => tool.name === 'apply_changes')
  assert.match(apply?.description || '', /by_hand are not made/)
  assert.match(apply?.description || '', /changes_left/)
  assert.match(apply?.description || '', /problem tracks are not among them/)
  assert.match(apply?.description || '', /problems_left/)
  assert.equal(done.problems_left, 0)

  // Problem tracks that still wait are counted apart from the changes.
  const problem = { id: 'i1', side: 'destination' as const, kind: 'unavailable' as const }
  await saveState({
    pairs: [toApple],
    plans: [{ ...onlyByHand, id: 'rest', issues: [{ ...problem, position: 0, candidates: [] }] }],
    events: [],
  })
  const withProblem = await describeApplied({ added: 1, removed: 0, left: 2 }, 'a')
  assert.equal(withProblem.changes_left, 2)
  assert.equal(withProblem.problems_left, 1)
  assert.equal(withProblem.next, 'Call get_decisions to see what is still waiting.')
})

test('a check with nothing but by-hand removals is not reported as ready to apply', () => {
  const [issue, ...others] = findIssues({ ...healthy, pairs: [toApple], plans: [onlyByHand] })
  assert.equal(others.length, 0)
  assert.equal(issue.kind, 'removals_by_hand')
  assert.equal(issue.actor, 'user')
  assert.equal(
    issue.next,
    'Ask the person to remove the listed tracks in Apple Music, then call check_sync.',
  )
  assert.doesNotMatch(issue.next, /apply_changes/)
  assert.doesNotMatch(issue.message, /ready to apply/)
  // With additions as well, only those count as ready.
  const [ready] = findIssues({ ...healthy, pairs: [toApple], plans: [addAndByHand] })
  assert.equal(ready.kind, 'changes_ready')
  assert.match(ready.message, /has 1 change, none need a decision, and 2 removals for the person/)
  assert.match(ready.next, /does not make the removals marked by_hand/)
  assert.equal(reviewSummary(onlyByHand), '2 removals for the person to make in Apple Music')
  assert.equal(describePlan(toApple, onlyByHand).can_apply, false)
})

test('a request over the size limit is answered 413, not as a parse error', async () => {
  const { readRequest } = await import('../lib/mcp/rpc.ts')
  const post = (body: string, type: string | null = 'application/json') =>
    new Request('http://localhost/api/mcp', {
      method: 'POST',
      // A Blob without a type is a body sent with no Content-Type at all.
      body: type === null ? new Blob([body]) : body,
      headers: type === null ? {} : { 'Content-Type': type },
    })
  assert.deepEqual(await readRequest(post('{"a":1}')), { body: { a: 1 } })
  assert.deepEqual(await readRequest(post('{"a":1}', 'Application/JSON; charset=utf-8')), {
    body: { a: 1 },
  })
  // What a web page can post to another site without asking is not read.
  for (const type of ['text/plain', 'application/x-www-form-urlencoded', 'text/json', null])
    assert.deepEqual(
      await readRequest(post('{"a":1}', type)),
      { status: 415, code: -32600, message: 'Content-Type must be application/json.' },
      String(type),
    )
  assert.deepEqual(await readRequest(post('{')), {
    status: 400,
    code: -32700,
    message: 'Parse error.',
  })
  assert.deepEqual(await readRequest(post(JSON.stringify({ pad: 'x'.repeat(100_001) }))), {
    status: 413,
    code: -32600,
    message: 'Request larger than 100 KB.',
  })
})

test('get_status counts playlists as list_playlists lists them, and gives no state for a stopped downloader', async () => {
  const url = 'https://music.apple.com/us/playlist/mix/pl.abc'
  await fs.writeFile(path.join(directory, 'playlists.txt'), `${url}\n`)
  // A downloader that stopped while it was syncing.
  await fs.writeFile(
    path.join(directory, '.downloader-heartbeat'),
    JSON.stringify({ ts: 1, iso: '1970-01-01T00:00:01Z', state: 'syncing' }),
  )
  await saveState({
    pairs: [pair({ downloadUrl: url }), pair({ id: 'b', name: 'Other' })],
    plans: [],
    events: [],
  })
  const status = JSON.parse((await callTool('get_status', {})).content[0].text)
  const list = JSON.parse((await callTool('list_playlists', {})).content[0].text).playlists
  // One playlist is both downloaded and synced: two entries, not three.
  assert.equal(list.length, 2)
  assert.equal(status.playlists, 2)
  assert.equal(status.downloader.running, false)
  assert.equal(status.downloader.state, null)
  await fs.writeFile(
    path.join(directory, '.downloader-heartbeat'),
    JSON.stringify({ ts: Date.now() / 1000, state: 'syncing' }),
  )
  const alive = JSON.parse((await callTool('get_status', {})).content[0].text)
  assert.equal(alive.downloader.state, 'syncing')
  await fs.rm(path.join(directory, 'playlists.txt'))
  await fs.rm(path.join(directory, '.downloader-heartbeat'))
})

test('a running check is told by get_status, list_playlists and the refusal of anything else', async () => {
  await saveState({
    pairs: [
      pair({ id: 'a', name: 'Mix', error: 'No answer.' }),
      pair({ id: 'b', name: 'Other', error: 'No answer.' }),
    ],
    plans: [],
    events: [],
  })
  const read = async (name: string) => JSON.parse((await callTool(name, {})).content[0].text)
  assert.equal((await read('get_status')).check_running_for, null)
  await locked(async () => {
    const status = await read('get_status')
    assert.equal(status.check_running_for, 'a')
    const issue = status.issues.find((item: { pair_id?: string }) => item.pair_id === 'a')
    assert.match(issue.next, /^A check of this playlist is running\. Call get_status again/)
    const other = status.issues.find((item: { pair_id?: string }) => item.pair_id === 'b')
    assert.match(other.next, /^A check of another playlist is running\. Call get_status again/)
    const { playlists } = await read('list_playlists')
    assert.deepEqual(
      playlists.map((item: Record<string, unknown>) => [item.status, item.check_running]),
      [
        ['Checking…', true],
        ['Last check failed', undefined],
      ],
    )
    const refused = await callTool('check_sync', { pair_id: 'b' })
    assert.match(refused.content[0].text, /^“Mix” is being checked\. Try again when the check/)
    // What the running check may replace is not offered for approval.
    const state = await readState()
    await saveState({ ...state, plans: [planOf({ pairId: 'b', removals: [song('r')] })] })
    const decisions = JSON.parse(
      (await callTool('get_decisions', { pair_id: 'b' })).content[0].text,
    )
    assert.equal(decisions.can_apply, false)
    assert.match(decisions.cannot_apply_because, /^“Mix” is being checked/)
    // The count of changes stays beside the check of the playlist itself.
    await saveState({
      ...state,
      pairs: [pair({ id: 'a', name: 'Mix', checkedAt: new Date().toISOString() })],
      plans: [planOf({ removals: [song('r')] })],
    })
    assert.match((await read('list_playlists')).playlists[0].status, /1 .*\(being checked now\)$/)
  }, 'a')
})

test('search_service is not called read-only, since it spends allowance', () => {
  const tool = TOOLS.find((item) => item.name === 'search_service')
  assert.equal(tool?.annotations.readOnlyHint, false)
  assert.doesNotMatch(tool?.description || '', /read-only/i)
  assert.match(tool?.description || '', /Changes nothing; spends search allowance/)
  assert.match(tool?.description || '', /ids are not for decide/)
})

test('arguments that are a list are refused, arguments left out are none', async () => {
  const list = await rpc('tools/call', { name: 'get_status', arguments: [] })
  assert.equal(list?.error?.code, -32602)
  const words = await rpc('tools/call', { name: 'get_status', arguments: 'x' })
  assert.equal(words?.error?.code, -32602)
  const none = await rpc('tools/call', { name: 'get_status' })
  assert.deepEqual(none?.result?.content, [{ type: 'text', text: 'get_status:{}' }])
})

test('get_decisions explains the kinds of problem and the states of a plan', () => {
  const description = TOOLS.find((item) => item.name === 'get_decisions')?.description || ''
  for (const word of [
    'unavailable',
    'changed',
    'not-original',
    'pending',
    'applying',
    'applied',
    'failed',
  ])
    assert.match(description, new RegExp(`\`${word}\``), word)
  assert.match(description, /removals\[\]\.by_hand/)
})

test('an expired download session is reported once even if every playlist paused', () => {
  const lastError = 'Sign in to Apple Music again in Settings to resume downloads.'
  const paused = playlist({ status: 'failed', lastError })
  const issues = findIssues({ ...healthy, downloadAccount: 'expired', playlists: [paused, paused] })
  assert.deepEqual(
    issues.map((issue) => issue.kind),
    ['download_signin_expired'],
  )
  assert.match(issues[0].next, /Never ask for a password or code/)
})

test('an agent is not told to change a sync option that no tool changes', async () => {
  assert.equal(
    forAgent(BLOCKED),
    'Apple Music does not let apps remove playlist tracks. Ask the person to remove the listed tracks in Apple Music, then call check_sync, or ask the person to change this sync to additions only in the web UI.',
  )
  // The service is the one the sentence names.
  assert.equal(
    forAgent('Remove the listed tracks in YouTube Music, then select Check now.'),
    'Ask the person to remove the listed tracks in YouTube Music, then call check_sync.',
  )
  assert.equal(describePlan(toApple, onlyByHand).cannot_apply_because, forAgent(BLOCKED))
  // apply_changes is refused with the same sentence.
  await saveMcpConfig({ writes: true })
  await saveState({ pairs: [toApple], plans: [onlyByHand], events: [] })
  const refusal = await errorOf('apply_changes', { plan_id: 'plan', approved_by_user: true })
  assert.match(
    refusal,
    /ask the person to change this sync to additions only in the web UI\. Nothing was done\.$/,
  )
  await saveMcpConfig({ writes: false })
})

// --- Round 3 -------------------------------------------------------------------

/** Two playlists held in memory, in place of the music services. */
function services(lists: Record<string, Track[]>, failing: { reads?: string } = {}) {
  const made: string[] = []
  const service = (name: string): MusicProvider => ({
    listPlaylists: async () => [],
    tracks: async (id) => {
      if (failing.reads === id) throw new Error('The service did not answer.')
      return [...(lists[id] || [])]
    },
    search: async (wanted) => [{ ...wanted, id: `found-${wanted.id}` }],
    searchText: async (query) => [{ id: `text-${query}`, title: query, artist: 'Artist' }],
    freeSearch: true,
    add: async (id, added, position) => {
      lists[id].splice(position ?? lists[id].length, 0, added)
    },
    remove: async (id, removed) => {
      lists[id] = lists[id].filter((item) => item.id !== removed.id)
    },
    canRemove: name === 'youtube',
  })
  const factory = async (name: 'apple' | 'youtube') => {
    made.push(name)
    return service(name)
  }
  return { factory, made }
}
const allowWrites = async (run: () => Promise<void>) => {
  await saveMcpConfig({ writes: true })
  try {
    await run()
  } finally {
    await saveMcpConfig({ writes: false })
  }
}
/** A plan whose one problem is the first track of the YouTube Music playlist. */
const withProblem = (lists: Record<string, Track[]>) =>
  planOf({
    destinationHash: fingerprint(lists.yt1),
    issues: [
      {
        id: 'i1',
        side: 'destination',
        kind: 'changed',
        position: 0,
        was: song('1'),
        now: lists.yt1[0],
        candidates: [song('1')],
      },
    ],
  })

test('expired, invalid and future checks refuse decisions even with explicit approval', async () => {
  const { repairIssue, keepIssue, applyPlan } = await import('../lib/bridge/engine.ts')
  const lists = { 'p.1': [song('1')], yt1: [song('old')] }
  const { factory, made } = services(lists)
  await allowWrites(async () => {
    for (const stamp of [
      new Date(Date.now() - 31 * 60_000).toISOString(),
      'invalid date',
      new Date(Date.now() + 60_000).toISOString(),
    ]) {
      const plan = { ...withProblem(lists), createdAt: stamp, additions: mixed.additions }
      await saveState({ pairs: [pair()], plans: [plan], events: [] })
      const described = describePlan(pair(), plan)
      assert.equal(described.can_apply, false)
      assert.deepEqual(described.additions[0].decisions, [])
      assert.deepEqual(described.problems[0].decisions, [])
      assert.deepEqual(described.problems[0].tools, [])
      const result = await callTool(
        'decide',
        {
          plan_id: plan.id,
          decision: 'replace_entry',
          issue_id: 'i1',
          target_id: '1',
          approved_by_user: true,
        },
        factory,
      )
      assert.equal(result.isError, true)
      assert.match(result.content[0].text, /check_sync/)
      // The UI and worker can call the engine directly. Guard the same plan under its lock.
      await assert.rejects(repairIssue(plan.id, 'i1', '1', factory), /out of date/)
      await assert.rejects(keepIssue(plan.id, 'i1'), /out of date/)
      await assert.rejects(applyPlan(plan.id, factory), /out of date/)
      assert.deepEqual(made, [])
      assert.deepEqual((await readState()).plans, [plan])
    }
  })
  await saveState({ pairs: [], plans: [], events: [] })
})

test('replace_entry returns the plan of the check that follows, under its new plan_id', async () => {
  const lists = { 'p.1': [song('1')], yt1: [{ id: 'old', title: 'Other', artist: 'Someone' }] }
  await saveState({ pairs: [pair()], plans: [withProblem(lists)], events: [] })
  await allowWrites(async () => {
    const result = await callTool(
      'decide',
      {
        plan_id: 'plan',
        decision: 'replace_entry',
        issue_id: 'i1',
        target_id: '1',
        approved_by_user: true,
      },
      services(lists).factory,
    )
    assert.notEqual(result.isError, true, result.content[0].text)
    const answer = JSON.parse(result.content[0].text)
    assert.equal(answer.replaced, true)
    assert.deepEqual(
      lists.yt1.map((item) => item.id),
      ['1'],
    )
    // The plan of the new check, as get_decisions gives it.
    assert.equal(typeof answer.plan_id, 'string')
    assert.notEqual(answer.plan_id, 'plan')
    assert.equal(answer.pair_id, 'a')
    assert.deepEqual(answer.problems, [])
    assert.equal(answer.unchanged, 1)
    const read = JSON.parse((await callTool('get_decisions', { pair_id: 'a' })).content[0].text)
    assert.equal(read.plan_id, answer.plan_id)
  })
})

test('replace_entry says the old plan_id is void when the check after it fails', async () => {
  const lists = { 'p.1': [song('1')], yt1: [{ id: 'old', title: 'Other', artist: 'Someone' }] }
  await saveState({ pairs: [pair()], plans: [withProblem(lists)], events: [] })
  await allowWrites(async () => {
    const result = await callTool(
      'decide',
      {
        plan_id: 'plan',
        decision: 'replace_entry',
        issue_id: 'i1',
        target_id: '1',
        approved_by_user: true,
      },
      // The playlist that is copied from cannot be read, so the check fails.
      services(lists, { reads: 'p.1' }).factory,
    )
    assert.notEqual(result.isError, true, result.content[0].text)
    const answer = JSON.parse(result.content[0].text)
    assert.equal(answer.replaced, true)
    assert.equal(answer.plan_id, null)
    assert.match(answer.check_again, /The track was replaced/)
    assert.match(answer.check_again, /Call check_sync/)
    assert.match(answer.check_again, /plan_id used for this call is void/)
    assert.doesNotMatch(answer.check_again, /Check now/)
  })
  const description = TOOLS.find((item) => item.name === 'decide')?.description || ''
  assert.match(description, /old plan_id is void, so call check_sync/)
  assert.match(description, /plan of that new check/)
})

test('a search is counted only when it reaches the service', async () => {
  const { searchTimes } = await import('../lib/mcp/tools.ts')
  searchTimes.length = 0
  const lists = { 'p.1': [song('1')], yt1: [{ id: 'old', title: 'Other', artist: 'Someone' }] }
  const plan = {
    ...withProblem(lists),
    additions: [{ source: song('2'), candidates: [] }],
  }
  await saveState({ pairs: [pair()], plans: [plan], events: [] })
  const { factory, made } = services(lists)

  // Refused before any service is asked: nothing is counted.
  const refusals: [string, Record<string, unknown>][] = [
    ['find_replacements', { plan_id: 'no-such-plan', issue_id: 'i1' }],
    ['find_replacements', { plan_id: 'plan', issue_id: 'no-such-issue' }],
    ['search_recordings', { plan_id: 'no-such-plan', source_id: '2' }],
    ['search_recordings', { plan_id: 'plan', source_id: 'no-such-track' }],
  ]
  for (const [name, args] of refusals) {
    const result = await callTool(name, args, factory)
    assert.equal(result.isError, true, `${name} ${JSON.stringify(args)}`)
  }
  assert.deepEqual(made, [])
  assert.equal(searchTimes.length, 0)

  // A service that is not connected is not a search either.
  const notConnected = await callTool(
    'find_replacements',
    { plan_id: 'plan', issue_id: 'i1' },
    async () => {
      throw new Error('Connect YouTube Music first.')
    },
  )
  assert.equal(notConnected.isError, true)
  assert.equal(searchTimes.length, 0)

  const found = await callTool('find_replacements', { plan_id: 'plan', issue_id: 'i1' }, factory)
  assert.notEqual(found.isError, true, found.content[0].text)
  assert.equal(searchTimes.length, 1)
  // The search gave the plan a new plan_id; the next call uses it.
  const renewed = JSON.parse(found.content[0].text).plan_id
  const again = await callTool('search_recordings', { plan_id: renewed, source_id: '2' }, factory)
  assert.notEqual(again.isError, true, again.content[0].text)
  assert.equal(searchTimes.length, 2)
  await saveState({ pairs: [pair()], plans: [plan], events: [] })

  // With the hour's share used, the refusal comes before the plan is looked at.
  const { SEARCHES_PER_HOUR } = await import('../lib/mcp/tools.ts')
  while (searchTimes.length < SEARCHES_PER_HOUR) searchTimes.push(Date.now())
  const over = await callTool('find_replacements', { plan_id: 'plan', issue_id: 'i1' }, factory)
  assert.equal(over.isError, true)
  assert.match(over.content[0].text, /searches an hour/)
  assert.equal(searchTimes.length, SEARCHES_PER_HOUR)
  searchTimes.length = 0
  for (const name of ['find_replacements', 'search_recordings'])
    assert.match(
      TOOLS.find((item) => item.name === name)?.description || '',
      /only when it reaches the service/,
      name,
    )
})

test('check_downloads without a url says when the downloader is not running', async () => {
  const beat = path.join(directory, '.downloader-heartbeat')
  await fs.rm(beat, { force: true })
  const stopped = await callTool('check_downloads', {})
  assert.notEqual(stopped.isError, true)
  assert.match(stopped.content[0].text, /left for the downloader, which is not running/)
  await fs.writeFile(beat, JSON.stringify({ ts: Date.now() / 1000, state: 'idle' }))
  const running = await callTool('check_downloads', {})
  assert.match(running.content[0].text, /^The downloader was asked to check every playlist now/)
  await fs.rm(beat)
})

test('check_downloads says when the sign-in for downloads is missing or expired', async () => {
  const { NO_DOWNLOAD_SIGN_IN } = await import('../lib/mcp/tools.ts')
  const url = 'https://music.apple.com/us/playlist/mix/pl.abc'
  await fs.writeFile(path.join(directory, 'playlists.txt'), `${url}\n`)
  const status = path.join(directory, '.download-account.json')
  const answers = async () => [
    (await callTool('check_downloads', {})).content[0].text,
    (await callTool('check_downloads', { url })).content[0].text,
  ]
  await fs.rm(status, { force: true })
  for (const answer of await answers()) assert.ok(answer.endsWith(` ${NO_DOWNLOAD_SIGN_IN}`))
  for (const state of ['expired', 'signed-in', 'unavailable']) {
    await fs.writeFile(
      status,
      JSON.stringify({ state, password: 'sensitive-test-value', code: 'sensitive-test-value' }),
    )
    const reply = (await callTool('get_status', {})).content[0].text
    assert.doesNotMatch(reply, /sensitive-test-value/)
    const current = JSON.parse(reply).sign_ins.apple_music_downloads
    assert.equal(current.state, state)
    assert.equal(current.expired, state === 'expired')
    assert.equal(current.days_left, null)
    assert.equal(current.expires, null)
    for (const answer of await answers()) {
      assert.doesNotMatch(answer, /sensitive-test-value/)
      if (state === 'expired') assert.match(answer, /expired.*new sign-in/)
      if (state === 'signed-in') assert.doesNotMatch(answer, /new sign-in/)
      if (state === 'unavailable') assert.match(answer, /permissions/)
    }
  }
  await fs.rm(status)
})

test('a sentence for someone at the machine is marked as one to pass on', () => {
  const key = 'The endpoint rejected the API key. Check the key and its permissions.'
  assert.equal(
    forAgent(key),
    'The endpoint rejected the API key. Tell the person: Check the key and its permissions.',
  )
  assert.equal(
    forAgent(
      'YouTube Music could not be reached. Check the internet connection of the machine that runs the web UI, then try again.',
    ),
    'YouTube Music could not be reached. Tell the person: Check the internet connection of the machine that runs the web UI, then try again.',
  )
  assert.match(
    forAgent(
      'The web UI is not allowed to write to its config folder. Check the folder’s permissions, then try again.',
    ),
    /folder\. Tell the person: Check the folder’s permissions/,
  )
  assert.match(
    forAgent('The saved state.json is invalid. Restore a valid backup before continuing.'),
    /invalid\. Tell the person: Restore a valid backup/,
  )
  // Said once, however often the sentence passes through.
  assert.equal(forAgent(forAgent(key)), forAgent(key))
  // A sentence the agent can follow itself is not marked.
  assert.doesNotMatch(forAgent('Select Check now to try again.'), /Tell the person/)

  // The decision model is set under Settings, so its advice is the person's too (lib/bridge/ai.ts).
  assert.equal(
    forAgent('The model returned no text. Try a different model.'),
    'The model returned no text. Tell the person: Try a different model.',
  )
  assert.equal(
    forAgent('The model replied, but not in the expected format. Try a larger or newer model.'),
    'The model replied, but not in the expected format. Tell the person: Try a larger or newer model.',
  )
  assert.deepEqual(
    describePlan(
      pair(),
      planOf({ verifierError: 'The model returned no text. Try a different model.' }),
    ).notes,
    [
      'The decision model was not used: The model returned no text. Tell the person: Try a different model.',
    ],
  )

  // The notes of a plan go through the same rewording.
  const described = describePlan(pair(), planOf({ verifierError: key }))
  assert.deepEqual(described.notes, [
    'The decision model was not used: The endpoint rejected the API key. Tell the person: Check the key and its permissions.',
  ])
})

test('set_rules refuses lists and entries longer than the rules keep', async () => {
  const call = (rules: Record<string, unknown>) =>
    errorOf('set_rules', { rules, approved_by_user: true })
  assert.match(
    await call({ blocked: Array.from({ length: 51 }, (_, index) => `word ${index}`) }),
    /rules\.blocked must have at most 50 entries/,
  )
  assert.match(
    await call({ blocked: ['x'.repeat(61)] }),
    /rules\.blocked\[0\] must be at most 60 characters/,
  )
  assert.match(
    await call({ custom: Array.from({ length: 21 }, (_, index) => `rule ${index}`) }),
    /rules\.custom must have at most 20 entries/,
  )
  assert.match(
    await call({ custom: ['ok', 'x'.repeat(301)] }),
    /rules\.custom\[1\] must be at most 300 characters/,
  )
  // At the limits the arguments fit.
  const schema = TOOLS.find((item) => item.name === 'set_rules')!.inputSchema
  assert.equal(
    checkArguments(schema, {
      rules: {
        blocked: Array.from({ length: 50 }, () => 'x'.repeat(60)),
        custom: Array.from({ length: 20 }, () => 'x'.repeat(300)),
      },
      approved_by_user: true,
    }),
    null,
  )
  assert.match(
    TOOLS.find((item) => item.name === 'set_rules')?.description || '',
    /at most 50 entries of at most 60 characters, `custom` at most 20 of at most 300/,
  )
})

test('check_sync is not called idempotent, and the instructions explain HTTP 429', () => {
  const annotations = TOOLS.find((item) => item.name === 'check_sync')?.annotations
  assert.equal(annotations?.idempotentHint, undefined)
  assert.equal(annotations?.openWorldHint, true)
  assert.match(INSTRUCTIONS, /HTTP 429 means sign-in attempts are being held/)
  assert.match(
    TOOLS.find((item) => item.name === 'list_playlists')?.description || '',
    /changes = additions \+ removals \+ problem tracks; decisions = undecided additions \+ problem tracks/,
  )
})

// --- Round 4 -------------------------------------------------------------------

test('find_replacements returns the plan under a new plan_id, and the old one is void', async () => {
  const { searchTimes } = await import('../lib/mcp/tools.ts')
  searchTimes.length = 0
  const lists = { 'p.1': [song('1')], yt1: [{ id: 'old', title: 'Other', artist: 'Someone' }] }
  await saveState({ pairs: [pair()], plans: [withProblem(lists)], events: [] })
  const { factory } = services(lists)
  const found = await callTool('find_replacements', { plan_id: 'plan', issue_id: 'i1' }, factory)
  assert.notEqual(found.isError, true, found.content[0].text)
  const answer = JSON.parse(found.content[0].text)
  assert.equal(typeof answer.plan_id, 'string')
  assert.notEqual(answer.plan_id, 'plan')
  assert.equal(answer.problems[0].searched, true)
  // get_decisions gives the same id, and the id from before the search is refused.
  const read = JSON.parse((await callTool('get_decisions', { pair_id: 'a' })).content[0].text)
  assert.equal(read.plan_id, answer.plan_id)
  const stale = await callTool('find_replacements', { plan_id: 'plan', issue_id: 'i1' }, factory)
  assert.equal(stale.isError, true)
  assert.equal(
    stale.content[0].text,
    'This plan_id is no longer valid. Call get_decisions for the current one. Nothing was done.',
  )
  const fresh = await callTool(
    'find_replacements',
    { plan_id: answer.plan_id, issue_id: 'i1', query: 'Song 1 Artist' },
    factory,
  )
  assert.notEqual(fresh.isError, true, fresh.content[0].text)
  assert.notEqual(JSON.parse(fresh.content[0].text).plan_id, answer.plan_id)
  searchTimes.length = 0
  for (const name of ['find_replacements', 'search_recordings'])
    assert.match(
      TOOLS.find((item) => item.name === name)?.description || '',
      /Returns the plan with a new plan_id/,
      name,
    )
})

test('sentences that name a control of the web UI are reworded for an agent', async () => {
  const sentences: [string, RegExp][] = [
    [
      'This track was already unavailable at the first check, so its title is unknown. Select Search to find it by name, or replace it in the service’s own app.',
      /so its title is unknown\. Call find_replacements again with query set to the title and artist; ask the person for them\.$/,
    ],
    [
      'Choose a replacement from the search results.',
      /^target_id is not among candidates\[\]\.id of this problem\. Call get_decisions\.$/,
    ],
    [
      'Choose a recording from the search results.',
      /^target_id is not among candidates\[\]\.id of this track\. Call get_decisions\.$/,
    ],
    ['Choose a recording before accepting it.', /choose_recording, or skip_track/],
    [
      'Choose a recording for every unmatched track before applying.',
      /choose_recording or skip_track.*Call get_decisions/,
    ],
    [
      'Some recordings are flagged by your library rules. Choose another recording, select Keep this recording, or select Never add, before applying.',
      /choose_recording, keep_recording or skip_track.*Call get_decisions/,
    ],
    ['Connect YouTube Music first.', /^YouTube Music is not connected\. Ask the person/],
    [
      'Apple Music refused access. Disconnect and reconnect it in Settings, and allow the playlist permissions it asks for.',
      /Ask the person to disconnect and reconnect it under Settings, Sync services, and to allow/,
    ],
    [
      'The YouTube Music session expired. Disconnect and reconnect YouTube Music.',
      /Ask the person to disconnect and reconnect YouTube Music/,
    ],
    [
      'Apple Music does not let apps remove playlist tracks. Remove them in Apple Music, then select Check now.',
      /Ask the person to remove them in Apple Music, then call check_sync\.$/,
    ],
    [
      'The track was replaced. Remove the old track in Apple Music. Select Check now to see the playlist as it is now.',
      /Ask the person to remove the old track in Apple Music\. Call check_sync/,
    ],
  ]
  for (const [sentence, wanted] of sentences) {
    const said = forAgent(sentence)
    assert.match(said, wanted, sentence)
    assert.doesNotMatch(
      said,
      /\b[Ss]elect\b|search results|Reload|Check now|your library/,
      sentence,
    )
  }

  // The same through the tools: a target_id that is not a candidate, and a
  // problem track whose title was never known.
  const lists = { 'p.1': [song('1')], yt1: [{ id: 'old', title: 'Other', artist: 'Someone' }] }
  const plan = {
    ...withProblem(lists),
    additions: [{ source: song('2'), target: song('t2'), candidates: [song('t2')] }],
  }
  plan.issues!.push({
    id: 'i2',
    side: 'destination',
    kind: 'unavailable',
    position: 0,
    candidates: [],
  })
  await saveState({ pairs: [pair()], plans: [plan], events: [] })
  const { factory } = services(lists)
  const approved = { plan_id: 'plan', approved_by_user: true }
  await allowWrites(async () => {
    assert.equal(
      await errorOf('decide', {
        ...approved,
        decision: 'replace_entry',
        issue_id: 'i1',
        target_id: 'nope',
      }),
      'target_id is not among candidates[].id of this problem. Call get_decisions. Nothing was done.',
    )
    assert.equal(
      await errorOf('decide', {
        ...approved,
        decision: 'choose_recording',
        source_id: '2',
        target_id: 'nope',
      }),
      'target_id is not among candidates[].id of this track. Call get_decisions. Nothing was done.',
    )
    // Every refusal that wrote nothing says so, once.
    for (const [tool, args] of [
      ['decide', { decision: 'keep_entry', issue_id: 'i1' }],
      ['decide', { decision: 'skip_track', source_id: '2' }],
      ['apply_changes', {}],
    ] as const)
      assert.equal(
        await errorOf(tool, { ...args, plan_id: 'gone', approved_by_user: true }),
        'This plan_id is no longer valid. Call get_decisions for the current one. Nothing was done.',
      )
    assert.equal(
      await errorOf('decide', { ...approved, decision: 'keep_entry', issue_id: 'gone' }),
      'That problem is no longer listed. Call get_decisions for the current list. Nothing was done.',
    )
    assert.equal(
      await errorOf('decide', { ...approved, decision: 'skip_track', source_id: 'gone' }),
      'That track is no longer among the changes. Call get_decisions for the current list. Nothing was done.',
    )
    assert.equal(
      await errorOf('decide', { ...approved, decision: 'keep_entry' }),
      'This decision needs issue_id. Nothing was done.',
    )
  })
  const { searchTimes } = await import('../lib/mcp/tools.ts')
  searchTimes.length = 0
  const unknown = await callTool('find_replacements', { plan_id: 'plan', issue_id: 'i2' }, factory)
  assert.equal(unknown.isError, true)
  assert.match(unknown.content[0].text, /Call find_replacements again with query set to the title/)
  assert.doesNotMatch(unknown.content[0].text, /Select Search/)
  searchTimes.length = 0
})

test('check_downloads and set_rules reach no outside service', () => {
  for (const name of ['check_downloads', 'set_rules'])
    assert.equal(TOOLS.find((item) => item.name === name)?.annotations.openWorldHint, false, name)
})

test('get_decisions explains the fields that say whether and why a plan can be applied', () => {
  const description = TOOLS.find((item) => item.name === 'get_decisions')?.description || ''
  for (const field of [
    'can_apply',
    'cannot_apply_because',
    'notes[]',
    'problems[].searched',
    'additions[].chosen_by_decision_model',
    'verdict.kept_by_person',
  ])
    assert.ok(description.includes(field), field)
  // Every field named is one describePlan gives.
  const described = describePlan(
    pair(),
    planOf({
      additions: [
        {
          source: song('1'),
          target: song('t1'),
          candidates: [song('t1')],
          pickedByModel: true,
          verdict: { status: 'suspect', by: 'rules', issues: ['Live'], accepted: true },
        },
      ],
      issues: [{ id: 'i1', side: 'destination', kind: 'unavailable', position: 0, candidates: [] }],
    }),
  )
  assert.equal(typeof described.can_apply, 'boolean')
  assert.ok(Array.isArray(described.notes))
  assert.equal(described.problems[0].searched, false)
  assert.equal(described.additions[0].chosen_by_decision_model, true)
  assert.equal(described.additions[0].verdict?.kept_by_person, true)
})

test('a result that is an object is also given as structuredContent', async () => {
  await saveState({ pairs: [pair()], plans: [mixed], events: [] })
  for (const [name, args] of [
    ['get_status', {}],
    ['list_playlists', {}],
    ['get_decisions', { pair_id: 'a' }],
    ['get_rules', {}],
  ] as [string, Record<string, unknown>][]) {
    const result = await callTool(name, args)
    assert.notEqual(result.isError, true, name)
    assert.equal(typeof result.structuredContent, 'object', name)
    assert.deepEqual(result.structuredContent, JSON.parse(result.content[0].text), name)
  }
  // The list is inside an object, so it has structuredContent too.
  const list = await callTool('list_playlists', {})
  assert.deepEqual(Object.keys(JSON.parse(list.content[0].text)), ['playlists'])
  assert.ok(Array.isArray((list.structuredContent as { playlists: unknown }).playlists))
  assert.match(
    TOOLS.find((tool) => tool.name === 'list_playlists')?.description || '',
    /\{ playlists: \[\.\.\.\] \}/,
  )
  // Plain text and a refusal are text only.
  assert.equal('structuredContent' in (await callTool('read_log', {})), false)
  const refusal = await callTool('get_decisions', { pair_id: 'no-such-pair' })
  assert.equal(refusal.isError, true)
  assert.equal('structuredContent' in refusal, false)
  assert.ok(PROTOCOL_VERSIONS.includes('2025-06-18'))
})

test('a response posted by a client gets no answer, like a notification', async () => {
  for (const message of [
    { jsonrpc: '2.0', id: 7, result: {} },
    { jsonrpc: '2.0', id: 'a', error: { code: -32601, message: 'Method not found' } },
    { jsonrpc: '2.0', id: 7, result: null },
  ])
    assert.equal(await handleMessage(message, host), null, JSON.stringify(message))
  // Neither a request nor a response is still an error.
  const neither = (await handleMessage({ jsonrpc: '2.0', id: 7 }, host)) as {
    error: { code: number }
  }
  assert.equal(neither.error.code, -32600)
})

// --- Problem tracks after an apply --------------------------------------------

test('apply_changes counts the problem tracks that stay listed when no changes are left', async () => {
  const { describeApplied } = await import('../lib/mcp/tools.ts')
  const lists = { 'p.1': [song('1'), song('2')], yt1: [song('1')] }
  const problems = (['i1', 'i2'] as const).map((id) => ({
    id,
    side: 'destination' as const,
    kind: 'unavailable' as const,
    position: 0,
    candidates: [song('9')],
  }))
  await saveState({
    pairs: [pair()],
    plans: [
      planOf({
        sourceHash: fingerprint(lists['p.1']),
        destinationHash: fingerprint(lists.yt1),
        additions: [{ source: song('2'), target: song('2'), candidates: [song('2')] }],
        issues: problems,
      }),
    ],
    events: [],
  })
  await allowWrites(async () => {
    const result = await callTool(
      'apply_changes',
      { plan_id: 'plan', approved_by_user: true },
      services(lists).factory,
    )
    assert.notEqual(result.isError, true, result.content[0].text)
    const answer = JSON.parse(result.content[0].text)
    assert.notEqual(answer.plan_id, 'plan')
    assert.deepEqual(answer, {
      applied: true,
      added: 1,
      removed: 0,
      changes_left: 0,
      problems_left: 2,
      pair_id: 'a',
      plan_id: answer.plan_id,
      next: '2 problem tracks are still listed. Call get_decisions, then decide keep_entry or replace_entry for each, approved by the person.',
    })
    // The check stays open, so the problems can be decided and are counted everywhere.
    const read = JSON.parse((await callTool('get_decisions', { pair_id: 'a' })).content[0].text)
    assert.equal(read.state, 'pending')
    assert.equal(read.plan_id, answer.plan_id)
    assert.equal(read.problems.length, 2)
    for (const problem of read.problems) assert.ok(problem.decisions.includes('keep_entry'))
    const listed = JSON.parse((await callTool('list_playlists', {})).content[0].text)
    assert.equal(listed.playlists[0].needs_attention, true)
  })
})

// --- Years in the library rules ------------------------------------------------

test('set_rules refuses a year outside 1880 to 2200, and a first year after the last', async () => {
  const before = await readRules()
  const set = (rules: Record<string, unknown>) =>
    errorOf('set_rules', { rules, approved_by_user: true })
  for (const [field, value] of [
    ['yearFrom', 1879],
    ['yearFrom', 2201],
    ['yearTo', 1879],
    ['yearTo', 2201],
  ] as const)
    assert.equal(
      await set({ [field]: value }),
      `rules.${field} must be between 1880 and 2200. Nothing was done.`,
    )
  assert.equal(
    await set({ yearFrom: 2000, yearTo: 1990 }),
    'rules.yearFrom must not be after rules.yearTo. Nothing was done.',
  )
  // One end given alone is held against the end that is saved.
  await saveRules({ ...before, yearFrom: undefined, yearTo: 1990 })
  assert.equal(
    await set({ yearFrom: 2000 }),
    'rules.yearFrom must not be after rules.yearTo. Nothing was done.',
  )
  assert.equal((await readRules()).yearTo, 1990)
  assert.equal((await readRules()).yearFrom, undefined)
  // The ends of the range are the ones the rules themselves keep.
  await saveRules({ ...before, yearFrom: 1880, yearTo: 2200 })
  await assert.rejects(saveRules({ ...before, yearFrom: 1879 }), /between 1880 and 2200/)
  await assert.rejects(saveRules({ ...before, yearTo: 2201 }), /between 1880 and 2200/)
  await allowWrites(async () => {
    const saved = await callTool('set_rules', {
      rules: { yearFrom: 1880, yearTo: 2200 },
      approved_by_user: true,
    })
    assert.notEqual(saved.isError, true, saved.content[0].text)
  })
  const years = (
    TOOLS.find((tool) => tool.name === 'set_rules')?.inputSchema as {
      properties: { rules: { properties: Record<string, Record<string, unknown>> } }
    }
  ).properties.rules.properties
  for (const field of ['yearFrom', 'yearTo'])
    assert.deepEqual([years[field].minimum, years[field].maximum], [1880, 2200], field)
  await saveRules(before)
})

// --- Output schemas -------------------------------------------------------------

type Json = Record<string, unknown>
/** Where a schema may leave fields unnamed: the top of a result another tool's schema documents. */
const OPEN_AT = 'answer'
/** The tools whose schema names a few fields of the plan and leaves the rest to get_decisions. */
const PLAN_TOOLS = ['check_sync', 'find_replacements', 'search_recordings', 'decide']
/** Each tool whose schema leaves fields unnamed, and the tool whose schema lists them. */
const DOCUMENTED_BY: Record<string, string> = {
  ...Object.fromEntries(PLAN_TOOLS.map((name) => [name, 'get_decisions'])),
  set_rules: 'get_rules',
}
/** What of JSON Schema the output schemas use. Returns the first thing that does not fit. */
function schemaProblem(schema: Json, value: unknown, at = 'result', top = at): string | null {
  const actual =
    value === null
      ? 'null'
      : Array.isArray(value)
        ? 'array'
        : typeof value === 'number' && Number.isInteger(value)
          ? 'integer'
          : typeof value
  const types = ([] as string[]).concat((schema.type as string | string[]) ?? [])
  if (!types.length) return `${at} has no type in its schema`
  if (!types.some((type) => type === actual || (type === 'number' && actual === 'integer')))
    return `${at} is ${actual}, not ${types.join(' or ')}`
  if (Array.isArray(schema.enum) && !schema.enum.includes(value))
    return `${at} is ${JSON.stringify(value)}, not one of ${schema.enum.join(', ')}`
  if (actual === 'array') {
    for (const [index, item] of (value as unknown[]).entries()) {
      const problem = schemaProblem(schema.items as Json, item, `${at}[${index}]`, top)
      if (problem) return problem
    }
  }
  if (actual === 'object') {
    const properties = (schema.properties || {}) as Record<string, Json>
    // Only the result itself may leave fields unnamed, and only by saying so:
    // the tools that answer with a plan name a few fields and point to get_decisions.
    const open = schema.additionalProperties === true && at === OPEN_AT
    for (const key of (schema.required as string[]) || [])
      if (!(key in (value as Json))) return `${at}.${key} is required and missing`
    // A map (the rules' `flag`) gives one schema for every value.
    const each = schema.additionalProperties
    const map = each && typeof each === 'object' ? (each as Json) : null
    // The result itself says that it has no other fields. An object inside it
    // does not say so, and is held to the fields it names all the same.
    if (at === top && schema.additionalProperties !== false && !open)
      return `${at} allows fields its schema does not name`
    for (const [key, item] of Object.entries(value as Json)) {
      if (!properties[key]) {
        if (open) continue
        if (!map) return `${at}.${key} is not in the schema`
        const problem = schemaProblem(map, item, `${at}.${key}`, top)
        if (problem) return problem
        continue
      }
      const problem = schemaProblem(properties[key], item, `${at}.${key}`, top)
      if (problem) return problem
    }
  }
  return null
}

/** A result whose schema leaves fields unnamed, held against the full schema it points to. */
function fitsFull(name: string, result: Json): string | null {
  // What decide and set_rules add to it; their own schemas name these.
  const {
    replaced: _replaced,
    kept_existing: _kept,
    remove_old_entry_by_hand: _byHand,
    check_again: _again,
    check_again_pair_ids: _ids,
    saved: _saved,
    ...rest
  } = result
  const from = DOCUMENTED_BY[name]
  const full = TOOLS.find((tool) => tool.name === from)!.outputSchema!
  return schemaProblem(full, rest, `${name} as ${from} documents it`)
}

test('every tool whose result is an object has an output schema its results fit', async () => {
  const seen = new Set<string>()
  /** Calls a tool and holds its structuredContent against its outputSchema. */
  const fits = async (
    name: string,
    args: Json,
    factory?: ReturnType<typeof services>['factory'],
  ) => {
    const result = await callTool(name, args, factory)
    assert.notEqual(result.isError, true, `${name}: ${result.content[0].text}`)
    const schema = TOOLS.find((tool) => tool.name === name)?.outputSchema
    assert.ok(schema, `${name} has an outputSchema`)
    assert.equal(schema.type, 'object', name)
    assert.ok(result.structuredContent, `${name} gives structuredContent`)
    const open = name in DOCUMENTED_BY
    assert.equal(schema.additionalProperties, open, name)
    assert.equal(schemaProblem(schema, result.structuredContent, open ? OPEN_AT : name), null)
    // What such a tool leaves unnamed is held against the schema it points to.
    if (open) assert.equal(fitsFull(name, result.structuredContent), null, name)
    seen.add(name)
    return result.structuredContent as Json
  }
  const { searchTimes } = await import('../lib/mcp/tools.ts')
  searchTimes.length = 0
  const before = await readRules()

  // A plan with every optional field: a verdict, a model's choice, removals by
  // hand, a problem with both tracks, notes, and a reason it cannot be applied.
  const full = planOf({
    additions: [
      {
        source: { ...song('1'), album: 'Album', releaseDate: '1999-01-01' },
        target: song('t1'),
        candidates: [song('t1'), { ...song('t2'), album: 'Other', releaseDate: '2001' }],
        pickedByModel: true,
        verdict: {
          status: 'suspect',
          by: 'model',
          issues: ['Live'],
          originalAlbum: 'Album',
          originalYear: 1999,
          accepted: true,
        },
      },
      { source: song('2'), candidates: [], reason: 'Not searched yet: today’s allowance' },
    ],
    removals: [song('r1')],
    blocked: BLOCKED,
    removalsHeld: true,
    verifierError: 'The model returned no text. Try a different model.',
    issues: [
      {
        id: 'i1',
        side: 'destination',
        kind: 'not-original',
        position: 0,
        was: song('1'),
        now: song('x'),
        verdict: { status: 'suspect', by: 'rules', issues: ['Live'] },
        searched: true,
        candidates: [song('1')],
        suggestedId: '1',
      },
      { id: 'i2', side: 'source', kind: 'unavailable', position: 1, candidates: [] },
    ],
  })
  await saveState({
    pairs: [pair(), pair({ id: 'b', name: 'Failed', error: 'Connect Apple Music first.' })],
    plans: [full],
    events: [],
  })
  const status = await fits('get_status', {})
  assert.ok((status.issues as unknown[]).length > 0)
  await fits('list_playlists', {})
  const decisions = await fits('get_decisions', { pair_id: 'a' })
  assert.equal(typeof decisions.cannot_apply_because, 'string')
  // No plan: plan_id is null and a message says why.
  const empty = await fits('get_decisions', { pair_id: 'b' })
  assert.deepEqual([empty.plan_id, typeof empty.message], [null, 'string'])
  await fits('get_rules', {})

  const lists = {
    'p.1': [song('1'), song('2')],
    yt1: [{ id: 'old', title: 'Other', artist: 'Someone' }],
  }
  const fake = services(lists).factory
  await fits('check_sync', { pair_id: 'a' }, fake)
  await fits('search_service', { service: 'youtube_music', query: 'Song 1' }, fake)

  await allowWrites(async () => {
    const ready = () =>
      planOf({
        sourceHash: fingerprint(lists['p.1']),
        destinationHash: fingerprint(lists.yt1),
        additions: [
          {
            source: song('2'),
            target: song('2'),
            candidates: [song('2'), song('2b')],
            verdict: { status: 'suspect', by: 'rules', issues: ['Live'] },
          },
          { source: song('3'), target: song('3'), candidates: [song('3')] },
        ],
        issues: withProblem(lists).issues,
      })
    await saveState({ pairs: [pair()], plans: [ready()], events: [] })
    const yes = { approved_by_user: true }
    let plan = await fits('find_replacements', { plan_id: 'plan', issue_id: 'i1' }, fake)
    plan = await fits('search_recordings', { plan_id: plan.plan_id, source_id: '2' }, fake)
    const decide = (decision: string, more: Json) =>
      fits('decide', { plan_id: plan.plan_id, decision, ...more, ...yes }, fake)
    plan = await decide('choose_recording', { source_id: '2', target_id: '2b' })
    plan = await decide('keep_recording', { source_id: '2' })
    plan = await decide('skip_track', { source_id: '3' })
    plan = await decide('keep_entry', { issue_id: 'i1' })
    const applied = await fits('apply_changes', { plan_id: plan.plan_id, ...yes }, fake)
    assert.equal(applied.added, 1)

    // replace_entry, with the plan of the check that follows and without one.
    lists.yt1 = [{ id: 'old', title: 'Other', artist: 'Someone' }]
    await saveState({ pairs: [pair()], plans: [withProblem(lists)], events: [] })
    plan = { plan_id: 'plan' }
    const replaced = await decide('replace_entry', { issue_id: 'i1', target_id: '1' })
    assert.equal(replaced.replaced, true)
    lists.yt1 = [{ id: 'old', title: 'Other', artist: 'Someone' }]
    await saveState({ pairs: [pair()], plans: [withProblem(lists)], events: [] })
    const result = await callTool(
      'decide',
      { plan_id: 'plan', decision: 'replace_entry', issue_id: 'i1', target_id: '1', ...yes },
      services(lists, { reads: 'p.1' }).factory,
    )
    assert.notEqual(result.isError, true, result.content[0].text)
    assert.equal(result.structuredContent?.plan_id, null)
    assert.equal(
      schemaProblem(
        TOOLS.find((tool) => tool.name === 'decide')!.outputSchema!,
        result.structuredContent,
        OPEN_AT,
      ),
      null,
    )

    // What apply_changes answers with changes and removals by hand left.
    const { describeApplied } = await import('../lib/mcp/tools.ts')
    await saveState({ pairs: [toApple], plans: [{ ...onlyByHand, id: 'rest' }], events: [] })
    assert.equal(
      schemaProblem(
        TOOLS.find((tool) => tool.name === 'apply_changes')!.outputSchema!,
        JSON.parse(JSON.stringify(await describeApplied({ added: 1, removed: 0, left: 2 }, 'a'))),
      ),
      null,
    )
    await fits('set_rules', {
      rules: { yearFrom: 1960, yearTo: 1999, blocked: ['karaoke'] },
      ...yes,
    })
  })
  await saveRules(before)
  searchTimes.length = 0

  // Exactly the tools that answer with an object have a schema; the two that answer in text have none.
  const withSchema = TOOLS.filter((tool) => tool.outputSchema).map((tool) => tool.name)
  assert.deepEqual([...seen].sort(), [...withSchema].sort())
  assert.deepEqual(
    TOOLS.filter((tool) => !tool.outputSchema).map((tool) => tool.name),
    ['read_log', 'check_downloads'],
  )
  for (const name of ['read_log', 'check_downloads'])
    assert.equal('structuredContent' in (await callTool(name, {})), false, name)
  // The checker itself notices a field that is missing, unknown or of the wrong type.
  const schema = TOOLS.find((tool) => tool.name === 'apply_changes')!.outputSchema!
  const good = { applied: true, added: 1, removed: 0, changes_left: 0, problems_left: 0 }
  assert.equal(schemaProblem(schema, good), null)
  assert.match(schemaProblem(schema, { ...good, extra: 1 }) || '', /extra is not in the schema/)
  assert.match(schemaProblem(schema, { ...good, added: '1' }) || '', /added is string/)
  assert.match(schemaProblem(schema, { applied: true }) || '', /required and missing/)
  // A schema that leaves fields unnamed still holds the ones it names.
  const open = TOOLS.find((tool) => tool.name === 'decide')!.outputSchema!
  assert.equal(schemaProblem(open, { plan_id: null, more: 1 }, OPEN_AT), null)
  assert.match(schemaProblem(open, { more: 1 }, OPEN_AT) || '', /plan_id is required and missing/)
  assert.match(schemaProblem(open, { plan_id: 7 }, OPEN_AT) || '', /plan_id is integer/)
})

// --- Round 7 --------------------------------------------------------------------

test('the fields of a plan are listed once in tools/list, which stays under 26 KB', () => {
  // The whole answer, as it is sent.
  const size = Buffer.byteLength(
    JSON.stringify({ jsonrpc: '2.0', id: 1, result: { tools: TOOLS } }),
  )
  assert.ok(size < 26_000, `tools/list is ${size} bytes`)
  const lists = (tool: (typeof TOOLS)[number]) =>
    JSON.stringify(tool.outputSchema || {}).includes('matched_target_id')
  assert.deepEqual(
    TOOLS.filter(lists).map((tool) => tool.name),
    ['get_decisions'],
  )
  for (const name of PLAN_TOOLS) {
    const tool = TOOLS.find((item) => item.name === name)!
    assert.match(tool.description, /The answer has the shape get_decisions documents\./, name)
    assert.deepEqual((tool.outputSchema as { required: string[] }).required.slice(0, 1), [
      'plan_id',
    ])
  }
})

test('a plan that cannot be applied always says why, and apply_changes refuses it', async () => {
  const problem = {
    id: 'i1',
    side: 'destination' as const,
    kind: 'unavailable' as const,
    position: 0,
    candidates: [],
  }
  const fresh = () => new Date().toISOString()
  const onlyProblems = () => planOf({ createdAt: fresh(), issues: [problem] })
  const nothing = () => planOf({ createdAt: fresh() })
  const ONLY =
    'Nothing to apply: only problem tracks are left. Decide keep_entry or replace_entry for each.'
  const cases: Array<[() => Plan, string]> = [
    [onlyProblems, ONLY],
    [nothing, 'The last check found nothing to add, remove or decide.'],
  ]
  for (const [make, reason] of cases) {
    const described = describePlan(pair(), make())
    assert.equal(described.can_apply, false)
    assert.equal(described.cannot_apply_because, reason)
  }
  // One that can be applied gives no reason.
  const ready = planOf({
    createdAt: fresh(),
    additions: [{ source: song('1'), target: song('t1'), candidates: [song('t1')] }],
  })
  assert.equal(describePlan(pair(), ready).can_apply, true)
  assert.equal(describePlan(pair(), ready).cannot_apply_because, undefined)
  // Every other plan that cannot be applied has a reason too.
  for (const plan of [
    planOf({ createdAt: fresh(), state: 'applied' }),
    planOf({ issues: [problem] }),
    planOf({ createdAt: fresh(), additions: [{ source: song('1'), candidates: [] }] }),
    { ...onlyByHand, createdAt: fresh() },
  ]) {
    const described = describePlan(toApple, plan)
    assert.equal(described.can_apply, false)
    assert.equal(typeof described.cannot_apply_because, 'string')
  }
  assert.equal(
    describePlan(
      pair(),
      planOf({ createdAt: fresh(), additions: [{ source: song('1'), candidates: [] }] }),
    ).cannot_apply_because,
    '1 of the additions still needs a decision.',
  )
  assert.equal(
    describePlan(
      pair(),
      planOf({
        createdAt: fresh(),
        additions: ['1', '2'].map((id) => ({ source: song(id), candidates: [] })),
      }),
    ).cannot_apply_because,
    '2 of the additions still need a decision.',
  )

  await allowWrites(async () => {
    for (const [make, reason] of cases) {
      await saveState({ pairs: [pair()], plans: [make()], events: [] })
      const made = services({ 'p.1': [], yt1: [] })
      const result = await callTool(
        'apply_changes',
        { plan_id: 'plan', approved_by_user: true },
        made.factory,
      )
      assert.equal(result.isError, true)
      assert.equal(result.content[0].text, `${reason} Nothing was done.`)
      assert.equal('structuredContent' in result, false)
      // No service was asked, and the plan is as it was.
      assert.deepEqual(made.made, [])
      const [saved] = (await readState()).plans
      assert.deepEqual([saved.id, saved.state], ['plan', 'pending'])
    }
  })
  const apply = TOOLS.find((tool) => tool.name === 'apply_changes')?.description || ''
  assert.match(apply, /only by-hand removals, only problem tracks, or nothing at all/)
})

test('apply_changes says to call check_sync when the playlist could not be read again', async () => {
  const { describeApplied } = await import('../lib/mcp/tools.ts')
  const description = TOOLS.find((tool) => tool.name === 'get_decisions')?.description || ''
  assert.ok(
    description.includes(
      '`applied` (the additions and removals were made and nothing is left to decide)',
    ),
  )
  assert.ok(
    description.includes(
      '`failed` (the last apply stopped, or the playlist could not be read again afterwards; call check_sync)',
    ),
  )
  const problem = {
    id: 'i1',
    side: 'destination' as const,
    kind: 'unavailable' as const,
    position: 0,
    candidates: [],
  }
  // The saved plan is `failed`: no plan_id, and the next step is a new check.
  await saveState({
    pairs: [pair()],
    plans: [planOf({ state: 'failed', issues: [problem] })],
    events: [],
  })
  assert.deepEqual(await describeApplied({ added: 1, removed: 0, left: 0 }, 'a'), {
    applied: true,
    added: 1,
    removed: 0,
    changes_left: 0,
    problems_left: 1,
    removals_by_hand: undefined,
    pair_id: 'a',
    plan_id: undefined,
    next: 'The playlist could not be read again after the apply. Call check_sync: 1 problem track is still listed and can be decided after it.',
  })
  await saveState({
    pairs: [pair()],
    plans: [
      planOf({
        state: 'failed',
        additions: [{ source: song('3'), target: song('3'), candidates: [song('3')] }],
      }),
    ],
    events: [],
  })
  const left = await describeApplied({ added: 1, removed: 0, left: 1 }, 'a')
  assert.deepEqual(
    [left.changes_left, left.problems_left, left.plan_id, left.next],
    [1, 0, undefined, 'The playlist could not be read again after the apply. Call check_sync.'],
  )

  // Through the engine: the one addition is made, then the playlist cannot be
  // read, with a problem track left. The plan is `failed`, not `applied`.
  const lists = { 'p.1': [song('1'), song('2')], yt1: [song('1')] }
  await saveState({
    pairs: [pair()],
    plans: [
      planOf({
        createdAt: new Date().toISOString(),
        sourceHash: fingerprint(lists['p.1']),
        destinationHash: fingerprint(lists.yt1),
        additions: [{ source: song('2'), target: song('2'), candidates: [song('2')] }],
        issues: [{ ...problem, candidates: [song('9')] }],
      }),
    ],
    events: [],
  })
  const real = services(lists).factory
  let reads = 0
  const once: typeof real = async (name) => {
    const service = await real(name)
    return {
      ...service,
      tracks: async (id) => {
        if (id === 'yt1' && ++reads > 1) throw new Error('The service did not answer.')
        return service.tracks(id)
      },
    }
  }
  await allowWrites(async () => {
    const result = await callTool(
      'apply_changes',
      { plan_id: 'plan', approved_by_user: true },
      once,
    )
    assert.notEqual(result.isError, true, result.content[0].text)
    const answer = JSON.parse(result.content[0].text)
    assert.deepEqual(answer, {
      applied: true,
      added: 1,
      removed: 0,
      changes_left: 0,
      problems_left: 1,
      pair_id: 'a',
      next: 'The playlist could not be read again after the apply. Call check_sync: 1 problem track is still listed and can be decided after it.',
    })
    const read = JSON.parse((await callTool('get_decisions', { pair_id: 'a' })).content[0].text)
    assert.equal(read.state, 'failed')
    assert.equal(read.can_apply, false)
    assert.equal(read.cannot_apply_because, 'These changes are out of date. Call check_sync.')
    assert.deepEqual(read.problems[0].decisions, [])
  })
})

test('a decision that waits is the person’s, and the next step says to ask them', () => {
  const plan = planOf({ additions: [{ source: song('1'), candidates: [] }] })
  const [issue] = findIssues({ ...healthy, pairs: [pair()], plans: [plan] })
  assert.deepEqual([issue.kind, issue.actor], ['decisions_waiting', 'user'])
  assert.equal(
    issue.next,
    'Show the person the list from get_decisions and ask what to do for each. Record only the choices they approve, with decide.',
  )
  const [off] = findIssues({ ...healthy, pairs: [pair()], plans: [plan], writes: false })
  assert.match(off.next, /with decide \(needs the switch under Settings → Agents\)\.$/)
  // Saving the same rules twice leaves the same rules.
  const annotations = TOOLS.find((tool) => tool.name === 'set_rules')?.annotations
  assert.equal(annotations?.idempotentHint, true)
  assert.equal(annotations?.destructiveHint, true)
})

// --- Round 8 --------------------------------------------------------------------

test('each removal says why it is listed and where the track is', () => {
  const plan = planOf({
    removals: [
      { ...song('r1'), replaced: true, position: 0 },
      { ...song('r2'), position: 4 },
      song('r3'),
    ],
    blocked: BLOCKED,
  })
  assert.deepEqual(
    describePlan(toApple, plan).removals.map((item) => [
      item.track?.id,
      item.remove_from,
      item.by_hand,
      item.reason,
      item.position,
    ]),
    [
      ['r1', 'Apple Music', true, 'replaced', 1],
      ['r2', 'Apple Music', true, 'not_on_source', 5],
      ['r3', 'Apple Music', true, 'not_on_source', undefined],
    ],
  )
  const tool = TOOLS.find((item) => item.name === 'get_decisions')!
  // As it is sent: JSON has no undefined.
  const sent = JSON.parse(JSON.stringify(describePlan(toApple, plan)))
  assert.equal(schemaProblem(tool.outputSchema!, sent), null)
  assert.match(tool.description, /removals\[\]\.reason is `replaced` .* or `not_on_source`/)
  assert.match(tool.description, /position, on removals and problems, is .* counted from 1/)
  const decide = TOOLS.find((item) => item.name === 'decide')!.description
  assert.match(decide, /already in that playlist is not added again/)
  assert.match(
    decide,
    /Where Apple Music is copied to, the old entry stays under removals\[\] \(by_hand, reason `replaced`\) until the person removes it; where it is copied from, it is not listed again, so tell the person now\./,
  )
})

test('a plan with nothing but problem tracks is counted as problem tracks', () => {
  const problem = (id: string) => ({
    id,
    side: 'destination' as const,
    kind: 'unavailable' as const,
    position: 0,
    candidates: [],
  })
  const two = planOf({ issues: [problem('i1'), problem('i2')] })
  assert.equal(reviewSummary(two), '2 problem tracks need a decision')
  assert.equal(
    reviewSummary(planOf({ issues: [problem('i1')] })),
    '1 problem track needs a decision',
  )
  const [issue] = findIssues({ ...healthy, pairs: [pair()], plans: [two] })
  assert.equal(issue.kind, 'decisions_waiting')
  assert.equal(issue.message, 'In “Radio”, 2 problem tracks need a decision.')
  const entry = { key: 'pair:a', href: '', name: 'Radio', pair: pair(), plan: two }
  assert.equal(listStatus(entry, false), '2 problem tracks need a decision')
  // Removals the person makes are still counted after them.
  const withByHand = planOf({ issues: [problem('i1')], removals: [song('r')], blocked: BLOCKED })
  assert.equal(
    reviewSummary(withByHand),
    '1 problem track needs a decision, and 1 removal for the person to make in Apple Music',
  )
  // With a track to add or remove as well, the count is of changes, as before.
  assert.equal(
    reviewSummary(planOf({ issues: [problem('i1')], removals: [song('r')] })),
    '2 changes, 1 needs a decision',
  )
  assert.match(
    TOOLS.find((item) => item.name === 'list_playlists')!.description,
    /“2 problem tracks need a decision”/,
  )
})

test('replace_entry with a recording already in the playlist keeps that entry and adds nothing', async () => {
  // YouTube Music is copied to: the old entry is removed.
  const lists = {
    'p.1': [song('1')],
    yt1: [{ id: 'old', title: 'Other', artist: 'Someone' }, song('1')],
  }
  await saveState({ pairs: [pair()], plans: [withProblem(lists)], events: [] })
  const args = { decision: 'replace_entry', issue_id: 'i1', target_id: '1', approved_by_user: true }
  await allowWrites(async () => {
    const result = await callTool('decide', { plan_id: 'plan', ...args }, services(lists).factory)
    assert.notEqual(result.isError, true, result.content[0].text)
    const answer = JSON.parse(result.content[0].text)
    assert.deepEqual(
      [answer.replaced, answer.kept_existing, answer.remove_old_entry_by_hand],
      [true, true, undefined],
    )
    assert.deepEqual(
      lists.yt1.map((item) => item.id),
      ['1'],
    )
    assert.deepEqual([answer.problems, answer.removals, answer.additions], [[], [], []])
    assert.equal(fitsFull('decide', answer), null)
  })
  // Apple Music is copied to: the old entry is listed for the person to remove.
  const apple = {
    yt1: [song('1')],
    'p.1': [{ id: 'old', title: 'Other', artist: 'Someone' }, song('1')],
  }
  const plan = planOf({
    destinationHash: fingerprint(apple['p.1']),
    issues: [
      {
        id: 'i1',
        side: 'destination',
        kind: 'changed',
        position: 0,
        was: song('1'),
        now: apple['p.1'][0],
        candidates: [song('1')],
      },
    ],
  })
  const reversed = pair({ source: 'youtube', sourceId: 'yt1', destinationId: 'p.1' })
  await saveState({ pairs: [reversed], plans: [plan], events: [] })
  await allowWrites(async () => {
    const result = await callTool('decide', { plan_id: 'plan', ...args }, services(apple).factory)
    assert.notEqual(result.isError, true, result.content[0].text)
    const answer = JSON.parse(result.content[0].text)
    assert.deepEqual([answer.replaced, answer.kept_existing], [true, true])
    assert.match(answer.remove_old_entry_by_hand, /^Apple Music does not let apps remove/)
    // The old entry stays listed under removals, so the sentence for the other side is not said.
    assert.doesNotMatch(answer.remove_old_entry_by_hand, /not listed again/)
    // Nothing was written to the playlist.
    assert.deepEqual(
      apple['p.1'].map((item) => item.id),
      ['old', '1'],
    )
    assert.deepEqual(
      answer.removals.map((item: Json) => [
        (item.track as Json).id,
        item.by_hand,
        item.reason,
        item.position,
      ]),
      [['old', true, 'replaced', 1]],
    )
    assert.deepEqual([answer.problems, answer.additions, answer.can_apply], [[], [], false])
    // apply_changes has nothing to make, and says that nothing was done.
    const refusal = await callTool(
      'apply_changes',
      { plan_id: answer.plan_id, approved_by_user: true },
      services(apple).factory,
    )
    assert.equal(refusal.isError, true)
    assert.match(refusal.content[0].text, /^Apple Music does not let apps remove playlist tracks\./)
    assert.match(refusal.content[0].text, / Nothing was done\.$/)
  })
})

// --- Round 10 -------------------------------------------------------------------

test('after the rules change, a playlist is not called in sync until it is checked again', async () => {
  const { entryStatus } = await import('../lib/entries.ts')
  const RULES_CHANGED = 'The library rules changed since the last check. Call check_sync.'
  const lists = { 'p.1': [song('1')], yt1: [song('1')] }
  const checked = pair({ checkedAt: new Date().toISOString() })
  const never = pair({ id: 'b', name: 'Never', sourceId: 'p.2', destinationId: 'yt2' })
  const waiting = planOf({ additions: [{ source: song('2'), candidates: [] }] })
  const read = async (name: string, args: Json = {}) =>
    JSON.parse((await callTool(name, args)).content[0].text)
  const rowOf = async (id: string) =>
    (await read('list_playlists')).playlists.find((item: Json) => item.pair_id === id)
  const issuesOf = async (id: string) =>
    (await read('get_status')).issues.filter((item: Json) => item.pair_id === id)
  const before = await readRules()
  await saveState({ pairs: [checked, never], plans: [waiting], events: [] })
  await allowWrites(async () => {
    const change = { rules: { flag: { live: !before.flag.live } }, approved_by_user: true }
    assert.notEqual((await callTool('set_rules', change)).isError, true)
    // The changes that waited are gone, and nothing says the playlists are the same.
    const state = await readState()
    assert.deepEqual(state.plans, [])
    assert.deepEqual(
      state.pairs.map((item) => item.stale),
      ['rules', undefined],
    )
    const decisions = await read('get_decisions', { pair_id: 'a' })
    assert.deepEqual([decisions.plan_id, decisions.message], [null, RULES_CHANGED])
    assert.deepEqual(
      [(await rowOf('a')).status, (await rowOf('a')).needs_attention],
      [RULES_CHANGED, false],
    )
    assert.deepEqual(
      (await issuesOf('a')).map((item: Json) => [item.kind, item.actor, item.severity, item.next]),
      [['rules_changed', 'agent', 'info', 'Call check_sync for this synced playlist.']],
    )
    assert.equal(
      (await issuesOf('a'))[0].message,
      'The library rules changed since “Radio” was last checked, so what that check found no longer holds.',
    )
    // The web UI says it in its own words.
    const entry = { key: 'pair:a', href: '', name: 'Radio', pair: state.pairs[0] }
    assert.deepEqual(entryStatus(entry), {
      tone: '',
      label: 'Rules changed · check again',
      attention: false,
    })
    // A playlist that was never checked reads as before.
    assert.equal((await rowOf('b')).status, 'Not checked yet')
    assert.deepEqual(await issuesOf('b'), [])
    // A failed check is the more pressing thing to say, and does not end the wait.
    const failed = await callTool(
      'check_sync',
      { pair_id: 'a' },
      services(lists, { reads: 'yt1' }).factory,
    )
    assert.equal(failed.isError, true)
    assert.equal((await rowOf('a')).status, 'Last check failed')
    assert.equal((await readState()).pairs[0].stale, 'rules')
    // The next check that finishes ends it.
    const plan = await callTool('check_sync', { pair_id: 'a' }, services(lists).factory)
    assert.notEqual(plan.isError, true, plan.content[0].text)
    assert.equal((await readState()).pairs[0].stale, undefined)
    assert.equal((await rowOf('a')).status, 'In sync')
    assert.deepEqual(await issuesOf('a'), [])
    assert.equal(typeof (await read('get_decisions', { pair_id: 'a' })).plan_id, 'string')
    await callTool('set_rules', {
      rules: { flag: { live: before.flag.live } },
      approved_by_user: true,
    })
  })
  // Saved from the web UI, the rules do the same; an applied plan is kept, and its playlist marked.
  await saveState({
    pairs: [checked, never],
    plans: [planOf({ state: 'applied' })],
    events: [],
  })
  await saveRules({ ...before, flag: { ...before.flag, live: !before.flag.live } })
  const state = await readState()
  await saveRules(before)
  assert.deepEqual(
    [state.plans.length, state.pairs.map((item) => item.stale)],
    [1, ['rules', undefined]],
  )
  assert.equal(
    findIssues({ ...healthy, pairs: state.pairs, plans: state.plans })[0].kind,
    'rules_changed',
  )
  // With no plan saved and no rules changed, nothing claims the playlists are the same.
  await saveState({ pairs: [checked], plans: [], events: [] })
  assert.equal(
    (await read('get_decisions', { pair_id: 'a' })).message,
    'Nothing is saved from the last check. Call check_sync.',
  )
  await saveState({ pairs: [], plans: [], events: [] })
})

test('replace_entry on the Apple Music playlist that is copied from says the old entry is not listed again', async () => {
  const lists = { 'p.1': [{ id: 'old', title: 'Other', artist: 'Someone' }], yt1: [song('1')] }
  const plan = planOf({
    sourceHash: fingerprint(lists['p.1']),
    issues: [
      {
        id: 'i1',
        side: 'source',
        kind: 'changed',
        position: 0,
        was: song('1'),
        now: lists['p.1'][0],
        candidates: [song('1')],
      },
    ],
  })
  await saveState({ pairs: [pair()], plans: [plan], events: [] })
  await allowWrites(async () => {
    const result = await callTool(
      'decide',
      {
        plan_id: 'plan',
        decision: 'replace_entry',
        issue_id: 'i1',
        target_id: '1',
        approved_by_user: true,
      },
      services(lists).factory,
    )
    assert.notEqual(result.isError, true, result.content[0].text)
    const answer = JSON.parse(result.content[0].text)
    assert.equal(
      answer.remove_old_entry_by_hand,
      'Apple Music does not let apps remove playlist tracks. Ask the person to remove “Other” (position 1) in Apple Music. It is not listed again: tell the person now.',
    )
    // The old entry is indeed nowhere in the plan that follows.
    assert.deepEqual([answer.removals, answer.problems], [[], []])
    assert.equal(fitsFull('decide', answer), null)
  })
})

test('a candidate the library rules flag says why, as a search of the service does', async () => {
  const rules = await readRules()
  assert.equal(rules.flag.compilation, true)
  const clean = { ...song('t1'), album: 'First' }
  const flagged = { ...song('t2'), album: 'Greatest Hits', compilation: true }
  const plan = planOf({
    additions: [{ source: song('1'), target: clean, candidates: [clean, flagged] }],
    issues: [
      {
        id: 'i1',
        side: 'destination',
        kind: 'not-original',
        position: 0,
        now: flagged,
        candidates: [flagged, clean],
      },
    ],
  })
  await saveState({ pairs: [pair()], plans: [plan], events: [] })
  const result = await callTool('get_decisions', { pair_id: 'a' })
  const answer = JSON.parse(result.content[0].text)
  const reasons = (list: Json[]) => list.map((item) => [item.id, item.rule_issues])
  const [, why] = reasons(answer.additions[0].candidates)[1]
  assert.ok(Array.isArray(why) && why.length > 0)
  // Left out, not empty, for a recording the rules do not object to.
  assert.deepEqual(reasons(answer.additions[0].candidates), [
    ['t1', undefined],
    ['t2', why],
  ])
  assert.deepEqual(reasons(answer.problems[0].candidates), [
    ['t2', why],
    ['t1', undefined],
  ])
  assert.equal('rule_issues' in answer.additions[0].candidates[0], false)
  const schema = TOOLS.find((tool) => tool.name === 'get_decisions')!.outputSchema!
  assert.equal(schemaProblem(schema, answer), null)
  // The same strings search_service gives for the recording.
  const { eraIssues } = await import('../lib/bridge/era.ts')
  assert.deepEqual(why, eraIssues(flagged, rules))
  // A sync whose rules check is off flags nothing.
  await saveState({ pairs: [pair({ eraCheck: false })], plans: [plan], events: [] })
  const off = JSON.parse((await callTool('get_decisions', { pair_id: 'a' })).content[0].text)
  assert.deepEqual(reasons(off.additions[0].candidates), [
    ['t1', undefined],
    ['t2', undefined],
  ])
  assert.match(
    TOOLS.find((tool) => tool.name === 'get_decisions')!.description,
    /A candidate the library rules flag says why in rule_issues, under problems\[\] too\./,
  )
  await saveState({ pairs: [], plans: [], events: [] })
})

test('a refusal says that nothing was done only when nothing was', async () => {
  const { searchTimes, SEARCHES_PER_HOUR } = await import('../lib/mcp/tools.ts')
  assert.equal(await errorOf('no_such_tool', {}), 'Unknown tool: no_such_tool. Nothing was done.')
  // The hour's searches are used.
  searchTimes.length = 0
  while (searchTimes.length < SEARCHES_PER_HOUR) searchTimes.push(Date.now())
  assert.match(
    await errorOf('find_replacements', { plan_id: 'plan', issue_id: 'i1' }),
    /^Agents may make 12 searches an hour, and this hour’s are used\. Try again in 60 minutes, or ask the person to search in the web UI\. Nothing was done\.$/,
  )
  searchTimes.length = 0
  assert.match(
    TOOLS.find((tool) => tool.name === 'find_replacements')!.description,
    /counts as one of the agent’s 12 searches an hour only when it reaches the service/,
  )
  // A playlist that changed since the check: no track was written, but the
  // plan is marked as failed, so "Nothing was done." is not said.
  const lists = { 'p.1': [song('1'), song('2')], yt1: [song('1')] }
  const plan = planOf({
    sourceHash: 'another reading',
    destinationHash: fingerprint(lists.yt1),
    additions: [{ source: song('2'), target: song('2'), candidates: [song('2')] }],
  })
  await saveState({ pairs: [pair()], plans: [plan], events: [] })
  await allowWrites(async () => {
    const result = await callTool(
      'apply_changes',
      { plan_id: 'plan', approved_by_user: true },
      services(lists).factory,
    )
    assert.equal(result.isError, true)
    assert.equal(
      result.content[0].text,
      'A playlist has changed since the last check. Call check_sync, then apply again. The new plan needs the person’s approval again.',
    )
    assert.deepEqual(
      lists.yt1.map((item) => item.id),
      ['1'],
    )
    assert.equal((await readState()).plans[0].state, 'failed')
  })
  await saveState({ pairs: [], plans: [], events: [] })
})

test('a check that found nothing is pending, and says so in words that fit', async () => {
  await saveState({ pairs: [pair()], plans: [planOf()], events: [] })
  const answer = JSON.parse((await callTool('get_decisions', { pair_id: 'a' })).content[0].text)
  assert.deepEqual(
    [answer.state, answer.can_apply, answer.cannot_apply_because],
    ['pending', false, 'The last check found nothing to add, remove or decide.'],
  )
  assert.match(
    TOOLS.find((tool) => tool.name === 'get_decisions')!.description,
    /`pending` \(the current plan; what it lists, if anything, waits\)/,
  )
  await allowWrites(async () => {
    assert.equal(
      await errorOf('apply_changes', { plan_id: 'plan', approved_by_user: true }),
      'The last check found nothing to add, remove or decide. Nothing was done.',
    )
  })
  await saveState({ pairs: [], plans: [], events: [] })
})

test('after a replacement, "try again" is said of the check, not of the replacement', async () => {
  const lists = { 'p.1': [song('1')], yt1: [{ id: 'old', title: 'Other', artist: 'Someone' }] }
  await saveState({ pairs: [pair()], plans: [withProblem(lists)], events: [] })
  const base = services(lists).factory
  // The playlist that is copied from does not answer, so the check that follows fails.
  const factory = async (name: 'apple' | 'youtube') => {
    const service = await base(name)
    return {
      ...service,
      tracks: async (id: string) => {
        if (id === 'p.1')
          throw new Error(
            'Apple Music did not answer within 30 seconds. Nothing further was sent. Try again in a few minutes.',
          )
        return service.tracks(id)
      },
    }
  }
  await allowWrites(async () => {
    const result = await callTool(
      'decide',
      {
        plan_id: 'plan',
        decision: 'replace_entry',
        issue_id: 'i1',
        target_id: '1',
        approved_by_user: true,
      },
      factory,
    )
    assert.notEqual(result.isError, true, result.content[0].text)
    const answer = JSON.parse(result.content[0].text)
    assert.equal(
      answer.check_again,
      'The track was replaced, but the playlists could not be checked again afterwards. Apple Music did not answer within 30 seconds. Nothing further was sent. Call check_sync again in a few minutes to see the playlist as it is now. The plan_id used for this call is void.',
    )
  })
  await saveState({ pairs: [], plans: [], events: [] })
})

// --- Round 11 --------------------------------------------------------------------

test('after the rules change, every answer about a playlist says so, whatever plan is saved', async () => {
  const { entryStatus } = await import('../lib/entries.ts')
  const RULES_CHANGED = 'The library rules changed since the last check. Call check_sync.'
  const checked = pair({ checkedAt: new Date().toISOString() })
  const read = async (name: string, args: Json = {}) =>
    JSON.parse((await callTool(name, args)).content[0].text)
  const before = await readRules()
  const other = { rules: { flag: { live: !before.flag.live } }, approved_by_user: true }
  await allowWrites(async () => {
    for (const state of ['applied'] as const) {
      await saveState({ pairs: [{ ...checked }], plans: [planOf({ state })], events: [] })
      const saved = await read('set_rules', other)
      // The answer names the playlists to check again.
      assert.deepEqual([saved.saved, saved.check_again_pair_ids], [true, ['a']])
      assert.equal(fitsFull('set_rules', saved), null)
      // The plan that no longer waits is kept, and is not what get_decisions answers.
      assert.equal((await readState()).plans.length, 1)
      const decisions = await read('get_decisions', { pair_id: 'a' })
      assert.deepEqual([decisions.plan_id, decisions.message], [null, RULES_CHANGED], state)
      assert.equal(
        (await read('list_playlists')).playlists.find((item: Json) => item.pair_id === 'a').status,
        RULES_CHANGED,
      )
      assert.deepEqual(
        (await read('get_status')).issues
          .filter((item: Json) => item.pair_id === 'a')
          .map((item: Json) => item.kind),
        ['rules_changed'],
      )
      await saveRules(before)
    }
    // An apply that failed is the more pressing thing, on every surface alike.
    const failed = planOf({ state: 'failed', error: 'The service did not answer.' })
    await saveState({ pairs: [{ ...checked }], plans: [failed], events: [] })
    await read('set_rules', other)
    assert.equal((await readState()).pairs[0].stale, 'rules')
    const decisions = await read('get_decisions', { pair_id: 'a' })
    assert.deepEqual([decisions.plan_id, decisions.state], ['plan', 'failed'])
    assert.deepEqual(
      (await read('get_status')).issues
        .filter((item: Json) => item.pair_id === 'a')
        .map((item: Json) => item.kind),
      ['sync_apply_failed'],
    )
    assert.equal(
      (await read('list_playlists')).playlists.find((item: Json) => item.pair_id === 'a').status,
      'Last apply failed',
    )
    await saveRules(before)
  })
  // One order for the card, list_playlists and get_status: a failure, then a
  // download in progress, then the change of rules, then tracks Apple lacks.
  const stale = { ...checked, stale: 'rules' as const, downloadUrl: 'https://x.example/pl.abc' }
  const entry = (status: PlaylistView['status'], extra: Partial<PlaylistView> = {}) => ({
    key: 'pair:a',
    href: '',
    name: 'Radio',
    pair: stale,
    playlist: playlist({ status, ...extra }),
  })
  const kindsOf = (status: PlaylistView['status']) =>
    findIssues({ ...healthy, pairs: [stale], playlists: [playlist({ status, missingCount: 1 })] })
      .map((item) => item.kind)
      .sort()
  assert.equal(listStatus(entry('failed'), false), 'Last download failed')
  assert.deepEqual(kindsOf('failed'), ['download_failed', 'rules_changed'])
  const running = entry('running', { progress: { current: 1, total: 4 } })
  assert.equal(listStatus(running, false), 'Downloading 1 of 4')
  assert.equal(listStatus(running, true), 'Download interrupted')
  assert.deepEqual(kindsOf('running'), ['rules_changed'])
  assert.equal(listStatus(entry('partial'), false), RULES_CHANGED)
  assert.equal(entryStatus(entry('partial')).label, 'Rules changed · check again')
  assert.deepEqual(kindsOf('partial'), ['rules_changed', 'tracks_missing'])
  assert.equal(listStatus(entry('complete'), false), RULES_CHANGED)
  await saveState({ pairs: [], plans: [], events: [] })
})

test('saving the rules as they are changes nothing, and saving them twice marks once', async () => {
  const { locked } = await import('../lib/bridge/storage.ts')
  const checked = pair({ checkedAt: new Date().toISOString() })
  const waiting = planOf({ additions: [{ source: song('2'), candidates: [] }] })
  const before = await readRules()
  const stateFile = path.join(directory, 'bridge', 'state.json')
  const rulesFile = path.join(directory, 'bridge', 'rules.json')
  const written = async (file: string) => (await fs.stat(file).catch(() => null))?.mtimeMs
  await saveState({ pairs: [checked], plans: [waiting], events: [] })
  const files = [await written(stateFile), await written(rulesFile)]
  await allowWrites(async () => {
    // From an agent: the same values, by the tool that is marked idempotent.
    for (const same of [
      { flag: { live: before.flag.live } },
      { blocked: before.blocked },
      { yearFrom: before.yearFrom ?? null },
    ]) {
      const result = await callTool('set_rules', { rules: same, approved_by_user: true })
      assert.notEqual(result.isError, true, result.content[0].text)
      const answer = JSON.parse(result.content[0].text)
      assert.deepEqual([answer.saved, answer.check_again_pair_ids], [true, []])
      assert.deepEqual(answer.rules, before)
    }
    // From the web UI: the route saves what the form holds, inside the lock.
    assert.deepEqual(await locked(() => saveRules(before)), before)
    assert.deepEqual(await locked(() => saveRules(JSON.parse(JSON.stringify(before)))), before)
    const state = await readState()
    assert.deepEqual(
      [state.plans.map((plan) => plan.id), state.pairs[0].stale],
      [['plan'], undefined],
    )
    assert.deepEqual([await written(stateFile), await written(rulesFile)], files)
    // A change discards what waits and marks the playlist. The same change
    // a second time is then no change.
    const change = { rules: { flag: { live: !before.flag.live } }, approved_by_user: true }
    const first = JSON.parse((await callTool('set_rules', change)).content[0].text)
    assert.deepEqual(first.check_again_pair_ids, ['a'])
    const marked = await readState()
    assert.deepEqual([marked.plans, marked.pairs[0].stale], [[], 'rules'])
    const at = await written(stateFile)
    const second = JSON.parse((await callTool('set_rules', change)).content[0].text)
    // The playlist still waits for its check, and is still named.
    assert.deepEqual([second.saved, second.check_again_pair_ids], [true, ['a']])
    assert.equal(await written(stateFile), at)
    // Changed back, the rules are other rules than the ones the mark was made
    // under, and the last check is no more known to hold: the mark stays.
    await callTool('set_rules', {
      rules: { flag: { live: before.flag.live } },
      approved_by_user: true,
    })
    assert.equal((await readState()).pairs[0].stale, 'rules')
  })
  assert.deepEqual(await readRules(), before)
  await saveState({ pairs: [], plans: [], events: [] })
})

test('the rules are not saved while a check or an apply is running', async () => {
  const { locked } = await import('../lib/bridge/storage.ts')
  const checked = pair({ checkedAt: new Date().toISOString() })
  const waiting = planOf({ additions: [{ source: song('2'), candidates: [] }] })
  const before = await readRules()
  const changed = { ...before, flag: { ...before.flag, live: !before.flag.live } }
  await saveState({ pairs: [checked], plans: [waiting], events: [] })
  await allowWrites(async () => {
    // A check and an apply hold the lock for as long as they run.
    await locked(async () => {
      const result = await callTool('set_rules', {
        rules: { flag: { live: changed.flag.live } },
        approved_by_user: true,
      })
      assert.equal(result.isError, true)
      assert.match(result.content[0].text, /Another check or change is still running/)
      // The web UI saves through the same lock.
      await assert.rejects(
        locked(() => saveRules(changed)),
        /Another check or change is still running/,
      )
    })
  })
  assert.deepEqual(await readRules(), before)
  const state = await readState()
  assert.deepEqual([state.plans.length, state.pairs[0].stale], [1, undefined])
  await saveState({ pairs: [], plans: [], events: [] })
})

test('after the options of a sync change, it is not called in sync until it is checked again', async () => {
  const { entryStatus } = await import('../lib/entries.ts')
  const { changeOptions } = await import('../lib/bridge/storage.ts')
  const OPTIONS_CHANGED = 'The sync options changed since the last check. Call check_sync.'
  const lists = { 'p.1': [song('1')], yt1: [song('1')] }
  const read = async (name: string, args: Json = {}) =>
    JSON.parse((await callTool(name, args)).content[0].text)
  const row = async () =>
    (await read('list_playlists')).playlists.find((item: Json) => item.pair_id === 'a')
  /** What the web UI's Options form does with one saved change. */
  const update = async (change: (pair: Pair) => void) => {
    const state = await readState()
    const discarded = changeOptions(state, state.pairs[0], () => change(state.pairs[0]))
    await saveState(state)
    return discarded
  }
  const fresh = () =>
    saveState({
      pairs: [pair({ checkedAt: new Date().toISOString(), mode: 'add', skipped: ['9'] })],
      plans: [planOf({ state: 'applied' })],
      events: [],
    })
  // What changes nothing a check proposes leaves the check as it is.
  await fresh()
  for (const same of [
    (item: Pair) => (item.name = 'Renamed'),
    (item: Pair) => (item.interval = 7200),
    (item: Pair) => (item.enabled = false),
    (item: Pair) => (item.downloadUrl = 'https://music.apple.com/us/playlist/mix/pl.abc'),
    (item: Pair) => (item.mode = 'add'),
    (item: Pair) => (item.auto = undefined),
    (item: Pair) => (item.eraCheck = true),
    (item: Pair) => delete item.accepted,
  ])
    assert.equal(await update(same), false)
  let state = await readState()
  assert.deepEqual([state.plans.length, state.pairs[0].stale], [1, undefined])
  // Each of these does.
  for (const [name, change] of [
    ['mode', (item: Pair) => (item.mode = 'mirror')],
    ['auto', (item: Pair) => (item.auto = 'additions')],
    ['rules check', (item: Pair) => (item.eraCheck = false)],
    ['skipped tracks', (item: Pair) => delete item.skipped],
  ] as Array<[string, (item: Pair) => void]>) {
    await fresh()
    assert.equal(await update(change), true, name)
    state = await readState()
    assert.deepEqual([state.plans, state.pairs[0].stale], [[], 'options'], name)
  }
  // Every surface says it, in its own words.
  assert.deepEqual(entryStatus({ key: 'pair:a', href: '', name: 'Radio', pair: state.pairs[0] }), {
    tone: '',
    label: 'Options changed · check again',
    attention: false,
  })
  assert.deepEqual([(await row()).status, (await row()).needs_attention], [OPTIONS_CHANGED, false])
  const decisions = await read('get_decisions', { pair_id: 'a' })
  assert.deepEqual([decisions.plan_id, decisions.message], [null, OPTIONS_CHANGED])
  assert.deepEqual(
    (await read('get_status')).issues
      .filter((item: Json) => item.pair_id === 'a')
      .map((item: Json) => [item.kind, item.actor, item.severity, item.message, item.next]),
    [
      [
        'options_changed',
        'agent',
        'info',
        'The sync options changed since “Radio” was last checked, so what that check found no longer holds.',
        'Call check_sync for this synced playlist.',
      ],
    ],
  )
  // A sync that was never checked has no check to be untrue.
  await saveState({ pairs: [pair({ mode: 'add' })], plans: [], events: [] })
  await update((item) => (item.mode = 'mirror'))
  assert.equal((await readState()).pairs[0].stale, undefined)
  // A change of rules on top is the one that is named; a failed check keeps
  // the mark, and the next check that finishes ends it.
  await fresh()
  await update((item) => (item.mode = 'mirror'))
  const failed = await callTool(
    'check_sync',
    { pair_id: 'a' },
    services(lists, { reads: 'yt1' }).factory,
  )
  assert.equal(failed.isError, true)
  assert.equal((await readState()).pairs[0].stale, 'options')
  assert.equal((await row()).status, 'Last check failed')
  const before = await readRules()
  await saveRules({ ...before, flag: { ...before.flag, live: !before.flag.live } })
  assert.equal((await readState()).pairs[0].stale, 'rules')
  await saveRules(before)
  const plan = await callTool('check_sync', { pair_id: 'a' }, services(lists).factory)
  assert.notEqual(plan.isError, true, plan.content[0].text)
  assert.equal((await readState()).pairs[0].stale, undefined)
  assert.equal((await row()).status, 'In sync')
  await saveState({ pairs: [], plans: [], events: [] })
})

test('one change is ready, several are, and the search tools name the same allowance', () => {
  const ready = (count: number) =>
    findIssues({
      ...healthy,
      pairs: [pair()],
      plans: [
        planOf({
          additions: Array.from({ length: count }, (_, at) => ({
            source: song(String(at)),
            target: song(String(at)),
            candidates: [],
          })),
        }),
      ],
    }).map((item) => [item.kind, item.message])
  assert.deepEqual(ready(1), [
    ['changes_ready', '“Radio” has 1 change, none need a decision. It is ready to apply.'],
  ])
  assert.deepEqual(ready(2), [
    ['changes_ready', '“Radio” has 2 changes, none need a decision. They are ready to apply.'],
  ])
  const describes = (name: string) => TOOLS.find((tool) => tool.name === name)!.description
  for (const name of ['find_replacements', 'search_service'])
    assert.match(describes(name), /one of the agent’s 12 searches an hour/, name)
  assert.match(
    describes('set_rules'),
    /afterwards call check_sync for each pair_id in `check_again_pair_ids`/,
  )
  assert.equal(
    forAgent('A playlist has changed since the last check. Select Check now, then apply again.'),
    'A playlist has changed since the last check. Call check_sync, then apply again. The new plan needs the person’s approval again.',
  )
})

// --- Round 12 --------------------------------------------------------------------

test('changes an interrupted apply left behind read as a failed apply everywhere, not as in sync', async () => {
  const { entryStatus, buildEntries } = await import('../lib/entries.ts')
  const { APPLY_INTERRUPTED, readStateSettled } = await import('../lib/bridge/engine.ts')
  const { locked } = await import('../lib/bridge/storage.ts')
  const read = async (name: string, args: Json = {}) =>
    JSON.parse((await callTool(name, args)).content[0].text)
  const checked = pair({ checkedAt: new Date().toISOString() })
  const left = () =>
    saveState({ pairs: [{ ...checked }], plans: [planOf({ state: 'applying' })], events: [] })
  // While an apply runs it holds the lock, and its changes are left as they are.
  await left()
  await locked(async () => {
    assert.equal((await readStateSettled()).plans[0].state, 'applying')
    assert.equal((await read('get_decisions', { pair_id: 'a' })).state, 'applying')
  })
  assert.equal((await readState()).plans[0].state, 'applying')
  // Nobody holds the lock: the process that was applying has stopped.
  const decisions = await read('get_decisions', { pair_id: 'a' })
  assert.deepEqual(
    [decisions.state, decisions.can_apply, decisions.notes],
    [
      'failed',
      false,
      [
        'Applying these changes was interrupted before it finished, so some of them may have been made. Call check_sync to see what is left.',
      ],
    ],
  )
  const state = await readState()
  assert.deepEqual(
    [state.plans[0].state, state.plans[0].error, state.events[0].message, state.events[0].status],
    ['failed', APPLY_INTERRUPTED, APPLY_INTERRUPTED, 'error'],
  )
  // The card, the list and the status say the same.
  for (const start of [left, async () => undefined]) {
    await start()
    const issue = (await read('get_status')).issues.find((item: Json) => item.pair_id === 'a')
    assert.deepEqual(
      [issue.kind, issue.actor, issue.next],
      [
        'sync_apply_failed',
        'agent',
        'Call check_sync for this synced playlist to read both playlists again, then get_decisions.',
      ],
    )
    assert.match(issue.message, /was interrupted before it finished/)
    assert.equal(
      (await read('list_playlists')).playlists.find((item: Json) => item.pair_id === 'a').status,
      'Last apply failed',
    )
  }
  const settled = await readStateSettled()
  const [entry] = buildEntries([], settled.pairs, settled.plans)
  assert.deepEqual(
    [entryStatus(entry).label, entryStatus(entry).attention],
    ['Last apply failed', true],
  )
  await saveState({ pairs: [], plans: [], events: [] })
})

test('replace_entry names the old entry by its album and its place, also when the check after it fails', async () => {
  const old = { id: 'old', title: 'Song 1', artist: 'Artist', album: 'Greatest Hits' }
  const lists = { 'p.1': [song('0'), old], yt1: [song('0'), song('1')] }
  const start = (now: Json | undefined) =>
    saveState({
      pairs: [pair()],
      plans: [
        planOf({
          sourceHash: fingerprint(lists['p.1']),
          issues: [
            {
              id: 'i1',
              side: 'source',
              kind: 'not-original',
              position: 1,
              ...(now ? { now: now as never } : {}),
              candidates: [song('1')],
            },
          ],
        }),
      ],
      events: [],
    })
  const replace = async (factory: ReturnType<typeof services>['factory']) => {
    const result = await callTool(
      'decide',
      {
        plan_id: 'plan',
        decision: 'replace_entry',
        issue_id: 'i1',
        target_id: '1',
        approved_by_user: true,
      },
      factory,
    )
    assert.notEqual(result.isError, true, result.content[0].text)
    return JSON.parse(result.content[0].text)
  }
  await allowWrites(async () => {
    // The replacement has the same title: the album and the place tell the old entry.
    await start(old)
    assert.equal(
      (await replace(services(lists).factory)).remove_old_entry_by_hand,
      'Apple Music does not let apps remove playlist tracks. Ask the person to remove “Song 1” from “Greatest Hits” (position 2) in Apple Music. It is not listed again: tell the person now.',
    )
    // The same name where the check after the replacement fails.
    lists['p.1'] = [song('0'), old]
    await start(old)
    const failed = await replace(services(lists, { reads: 'yt1' }).factory)
    assert.equal(failed.plan_id, null)
    assert.match(
      failed.check_again,
      /Ask the person to remove “Song 1” from “Greatest Hits” \(position 2\) in Apple Music\./,
    )
    assert.match(
      failed.remove_old_entry_by_hand,
      /remove “Song 1” from “Greatest Hits” \(position 2\) in Apple Music/,
    )
    // What is not known is left out.
    lists['p.1'] = [song('0'), old]
    await start(undefined)
    assert.match(
      (await replace(services(lists).factory)).remove_old_entry_by_hand,
      /Ask the person to remove the old track \(position 2\) in Apple Music\./,
    )
  })
  await saveState({ pairs: [], plans: [], events: [] })
})

// --- Round 13 --------------------------------------------------------------------

test('changes that are being applied right now say so everywhere, and nothing sends the agent to a check that would be refused', async () => {
  const { entryStatus, buildEntries } = await import('../lib/entries.ts')
  const { locked } = await import('../lib/bridge/storage.ts')
  const read = async (name: string, args: Json = {}) =>
    JSON.parse((await callTool(name, args)).content[0].text)
  const added = { source: song('1'), target: song('y1'), candidates: [song('y1')] }
  await saveState({
    pairs: [pair({ checkedAt: new Date().toISOString() })],
    plans: [planOf({ state: 'applying', additions: [added] })],
    events: [],
  })
  await allowWrites(async () => {
    // The apply holds the lock from start to end.
    await locked(async () => {
      const decisions = await read('get_decisions', { pair_id: 'a' })
      assert.deepEqual(
        [decisions.state, decisions.can_apply, decisions.cannot_apply_because],
        ['applying', false, 'These changes are being applied now. Try again in a moment.'],
      )
      assert.equal(
        await errorOf('apply_changes', { plan_id: 'plan', approved_by_user: true }),
        'These changes are being applied now. Try again in a moment. Nothing was done.',
      )
      // A check is refused meanwhile, in words that say the same. It wrote
      // nothing, and says so as every such refusal does.
      assert.equal(
        await errorOf('check_sync', { pair_id: 'a' }),
        'Another check or change is still running. Try again in a moment. Nothing was done.',
      )
      const listed = (await read('list_playlists')).playlists.find(
        (item: Json) => item.pair_id === 'a',
      )
      assert.deepEqual([listed.status, listed.needs_attention], ['Applying changes…', false])
      // Nothing is wrong, and nothing waits for anyone.
      assert.deepEqual(
        (await read('get_status')).issues.filter((item: Json) => item.pair_id === 'a'),
        [],
      )
      const state = await readState()
      const [entry] = buildEntries([], state.pairs, state.plans)
      assert.deepEqual(entryStatus(entry), {
        tone: 'status-busy',
        label: 'Applying changes…',
        attention: false,
      })
    })
  })
  await saveState({ pairs: [], plans: [], events: [] })
})

test('changes that were already applied, or are older than thirty minutes, say which, in get_decisions and in the refusal', async () => {
  const read = async (name: string, args: Json = {}) =>
    JSON.parse((await callTool(name, args)).content[0].text)
  const added = { source: song('1'), target: song('y1'), candidates: [song('y1')] }
  const old = new Date(Date.now() - 31 * 60_000).toISOString()
  const cases: Array<[Partial<Plan>, string]> = [
    [
      { state: 'applied' },
      'These changes were already applied. Call check_sync to see what is new.',
    ],
    [
      { createdAt: old, additions: [added] },
      'These changes are more than 30 minutes old. Call check_sync before applying.',
    ],
    [{ state: 'failed', error: 'Stopped.' }, 'These changes are out of date. Call check_sync.'],
  ]
  await allowWrites(async () => {
    for (const [extra, why] of cases) {
      await saveState({
        pairs: [pair({ checkedAt: old })],
        plans: [planOf(extra)],
        events: [],
      })
      const decisions = await read('get_decisions', { pair_id: 'a' })
      assert.deepEqual([decisions.can_apply, decisions.cannot_apply_because], [false, why])
      assert.equal(
        await errorOf('apply_changes', { plan_id: 'plan', approved_by_user: true }),
        `${why} Nothing was done.`,
      )
      // Nothing was written, and the plan is as it was.
      assert.equal((await readState()).plans[0].state, extra.state ?? 'pending')
    }
  })
  await saveState({ pairs: [], plans: [], events: [] })
})

test('tracks to decide that were checked more than thirty minutes ago say that a new check comes first', () => {
  const waits = {
    ...healthy,
    plans: [
      planOf({
        createdAt: '2026-01-01T00:00:00Z',
        additions: [{ source: song('1'), candidates: [] }],
      }),
    ],
  }
  const checked = Date.parse('2026-01-01T00:00:00Z')
  const step =
    'Show the person the list from get_decisions and ask what to do for each. Record only the choices they approve, with decide.'
  const [fresh] = findIssues({ ...waits, now: checked + 30 * 60_000 })
  assert.deepEqual([fresh.kind, fresh.next], ['decisions_waiting', step])
  const [aged] = findIssues({ ...waits, now: checked + 30 * 60_000 + 1 })
  assert.deepEqual(
    [aged.kind, aged.next],
    [
      'decisions_waiting',
      `These were checked more than 30 minutes ago: call check_sync first. Then ${step[0].toLowerCase()}${step.slice(1)}`,
    ],
  )
})

test('decide says that a decision covers every copy of a track, and that a kept recording is kept for every track', () => {
  const decide = TOOLS.find((tool) => tool.name === 'decide')!
  assert.ok(
    decide.description.includes(
      'A decision covers every copy of a track listed several times (same source_id).',
    ),
  )
  assert.ok(
    decide.description.includes(
      'keep_recording: add the matched recording of source_id although the library rules flag it. Remembered for that recording: every track waiting for it is kept too.',
    ),
  )
})

// --- Round 14 --------------------------------------------------------------------

test('apply_changes marks changes a stopped process left behind as failed, and refuses them', async () => {
  const added = { source: song('1'), target: song('y1'), candidates: [song('y1')] }
  await saveState({
    pairs: [pair()],
    plans: [planOf({ state: 'applying', additions: [added] })],
    events: [],
  })
  await allowWrites(async () => {
    assert.equal(
      await errorOf('apply_changes', { plan_id: 'plan', approved_by_user: true }),
      'These changes are out of date. Call check_sync. Nothing was done.',
    )
  })
  assert.equal((await readState()).plans[0].state, 'failed')
  await saveState({ pairs: [], plans: [], events: [] })
})

test('decide refuses changes that no longer wait in the words apply_changes has for them', async () => {
  const added = { source: song('1'), target: song('y1'), candidates: [song('y1')] }
  await allowWrites(async () => {
    for (const [state, why] of [
      ['applied', 'These changes were already applied. Call check_sync to see what is new.'],
      ['failed', 'These changes are out of date. Call check_sync.'],
    ] as const) {
      await saveState({
        pairs: [pair()],
        plans: [planOf({ state, additions: [added] })],
        events: [],
      })
      assert.equal(
        await errorOf('decide', {
          plan_id: 'plan',
          decision: 'skip_track',
          source_id: '1',
          approved_by_user: true,
        }),
        `${why} Nothing was done.`,
      )
      assert.equal(
        await errorOf('apply_changes', { plan_id: 'plan', approved_by_user: true }),
        `${why} Nothing was done.`,
      )
      assert.equal((await readState()).pairs[0].skipped, undefined)
    }
    // An addition nobody decided on: the count, and where the list is.
    await saveState({
      pairs: [pair()],
      plans: [planOf({ additions: [{ source: song('1'), candidates: [] }] })],
      events: [],
    })
    assert.equal(
      await errorOf('apply_changes', { plan_id: 'plan', approved_by_user: true }),
      '1 of the additions still needs a decision. Call get_decisions. Nothing was done.',
    )
  })
  await saveState({ pairs: [], plans: [], events: [] })
})

test('only a search that was refused for the lock gives its place in the hour back', async () => {
  const { searchTimes } = await import('../lib/mcp/tools.ts')
  const { locked } = await import('../lib/bridge/storage.ts')
  searchTimes.length = 0
  const lists = { yt1: [song('1')] }
  const args = { service: 'youtube_music', query: 'Song' }
  await locked(async () => {
    const result = await callTool('search_service', args, services(lists).factory)
    assert.match(
      result.content[0].text,
      /still running\. Try again in a moment\. Nothing was done\./,
    )
  })
  assert.equal(searchTimes.length, 0)
  // The service was asked and failed: that search was made.
  const result = await callTool('search_service', args, async (provider) => ({
    ...(await services(lists).factory(provider)),
    searchText: async () => {
      throw new Error('YouTube Music could not be reached.')
    },
  }))
  assert.equal(result.isError, true)
  assert.equal(searchTimes.length, 1)
  searchTimes.length = 0
})

test('the search tools refuse a plan that no longer waits in the words decide has for it', async () => {
  const { searchTimes } = await import('../lib/mcp/tools.ts')
  searchTimes.length = 0
  const lists = { 'p.1': [song('1')], yt1: [{ id: 'old', title: 'Other', artist: 'Someone' }] }
  for (const [state, said] of [
    ['applied', 'These changes were already applied. Call check_sync to see what is new.'],
    ['failed', 'These changes are out of date. Call check_sync.'],
  ] as const) {
    await saveState({ pairs: [pair()], plans: [{ ...withProblem(lists), state }], events: [] })
    const { factory, made } = services(lists)
    for (const [name, args] of [
      ['find_replacements', { issue_id: 'i1' }],
      ['search_recordings', { source_id: '1' }],
    ] as const) {
      const result = await callTool(name, { plan_id: 'plan', ...args }, factory)
      assert.equal(result.isError, true)
      assert.equal(result.content[0].text, `${said} Nothing was done.`, `${name} ${state}`)
    }
    assert.deepEqual(made, [])
  }
  assert.equal(searchTimes.length, 0)
})

test('the page lists changes while some are left, and none once all were written', async () => {
  const { reviewShown } = await import('../lib/entries.ts')
  const none = {
    ...withProblem({ 'p.1': [song('1')], yt1: [song('1')] }),
    issues: [],
    additions: [],
    removals: [],
  }
  const some = { ...none, additions: [{ source: song('2'), candidates: [] }] }
  assert.equal(reviewShown(undefined), false)
  assert.equal(reviewShown(none), false)
  assert.equal(reviewShown(some), true)
  assert.equal(reviewShown({ ...none, state: 'applied' }), false)
  assert.equal(reviewShown({ ...some, state: 'applying' }), true)
  assert.equal(reviewShown({ ...some, state: 'failed' }), true)
})

test('with the switch off no decision and no apply does anything, approved or not', async () => {
  const lists = { 'p.1': [song('1'), song('2')], yt1: [{ ...song('9'), entryId: 'e9' }] }
  const plan = planOf({
    ...withProblem(lists),
    additions: [{ source: song('2'), target: song('2'), candidates: [song('2')] }],
  })
  await saveState({ pairs: [pair()], plans: [plan], events: [] })
  await saveMcpConfig({ writes: false })
  const before = JSON.stringify([await readState(), await readMemory('pair'), lists])
  const { factory, made } = services(lists)
  for (const [tool, args] of [
    ['apply_changes', {}],
    ['decide', { decision: 'choose_recording', source_id: '2', target_id: '2' }],
    ['decide', { decision: 'keep_recording', source_id: '2' }],
    ['decide', { decision: 'skip_track', source_id: '2' }],
    ['decide', { decision: 'keep_entry', issue_id: 'i1' }],
    ['decide', { decision: 'replace_entry', issue_id: 'i1', target_id: '1' }],
  ] as const) {
    const answer = await callTool(
      tool,
      { ...args, plan_id: 'plan', approved_by_user: true },
      factory,
    )
    assert.equal(answer.isError, true)
    assert.match(answer.content[0].text, /^Not done\. Agents are not allowed to make changes\./)
  }
  assert.deepEqual(made, [])
  assert.equal(JSON.stringify([await readState(), await readMemory('pair'), lists]), before)
})

test('a search longer than a service takes is refused, not cut', async () => {
  assert.match(
    await errorOf('search_service', { service: 'apple_music', query: 'x'.repeat(201) }),
    /query must be at most 200 characters/,
  )
})

test('read_log finds an old line in a long log, and says when there is none', async () => {
  const log = path.join(directory, 'logs', 'downloader.log')
  const say = async (contains?: string) =>
    (await callTool('read_log', contains ? { contains } : {})).content[0].text
  await fs.rm(log, { force: true })
  assert.equal(await say('error'), 'The downloader has not written a log yet.')
  await fs.mkdir(path.dirname(log), { recursive: true })
  await fs.writeFile(log, '')
  assert.equal(await say('error'), 'The downloader has not written a log yet.')
  const fine = 'gamdl | Mix | Skipping "Song": Media file already exists\n'
  await fs.writeFile(log, `gamdl | Rock | Error downloading "One" | why\n${fine.repeat(9000)}`)
  assert.equal(await say('error'), 'gamdl | Rock | Error downloading "One" | why')
  assert.match(
    await say('nothing like it'),
    /^None of the last 9001 log lines contains that text\./,
  )
  await fs.rm(log, { force: true })
})

test('an agent is told when a playlist that is copied to is suddenly empty', async () => {
  const song = (id: string): Track => ({ id, title: `Song ${id}`, artist: 'Artist' })
  const waiting = (changes: Partial<Plan>) =>
    ({
      id: 'plan-1',
      pairId: 'a',
      createdAt: new Date().toISOString(),
      sourceHash: 's',
      destinationHash: 'd',
      additions: [{ source: song('1'), target: song('t1'), candidates: [song('t1')] }],
      removals: [],
      unmatchedDestination: [],
      unchanged: 0,
      state: 'pending',
      ...changes,
    }) as Plan
  const seen = async (plan: Plan) => {
    await saveState({ pairs: [pair()], plans: [plan], events: [] })
    const { issues } = (await callTool('get_status', {})).structuredContent as {
      issues: Array<{ kind: string; severity: string; message: string }>
    }
    const { notes } = (await callTool('get_decisions', { pair_id: 'a' })).structuredContent as {
      notes: string[]
    }
    const issue = issues.find((item) => /^(changes_ready|decisions_waiting)$/.test(item.kind))!
    return { ...issue, notes: notes.join(' ') }
  }
  const asked = /reads as empty now.*Ask the person whether they emptied it/
  const ready = await seen(waiting({ emptied: true }))
  assert.equal(ready.severity, 'warning')
  assert.match(ready.message, asked)
  assert.doesNotMatch(ready.message, /ready to apply/)
  assert.match(ready.notes, asked)
  const open = await seen(
    waiting({ emptied: true, additions: [{ source: song('1'), candidates: [] }] }),
  )
  assert.equal(open.kind, 'decisions_waiting')
  assert.match(open.message, asked)
  // Nothing to warn about: not waiting, or nothing to add or remove.
  for (const quiet of [
    waiting({ emptied: true, state: 'failed' }),
    waiting({ emptied: true, additions: [], unchanged: 1 }),
    waiting({ sourceEmptied: true }),
  ])
    assert.equal(emptiedNote(quiet), '')
  // The other way round: applying would empty the playlist that is copied to.
  const gone = /copied from had tracks at an earlier check and reads as empty now.*should stay/
  const removals = { additions: [], removals: [song('t1')], sourceEmptied: true }
  const less = await seen(waiting(removals))
  assert.equal(less.severity, 'warning')
  assert.match(less.message, gone)
  assert.doesNotMatch(less.message, /ready to apply/)
  assert.match(less.notes, gone)
  await saveState({
    pairs: [pair()],
    plans: [waiting({ ...removals, blocked: BLOCKED })],
    events: [],
  })
  const listed = (await callTool('get_status', {})).structuredContent!.issues as Array<{
    kind: string
    message: string
    next: string
  }>
  const byHand = listed.find((item) => item.kind === 'removals_by_hand')!
  assert.match(byHand.message, gone)
  assert.match(byHand.next, /^Ask the person whether they emptied the playlist\. Only if/)
  // Removals by hand beside a problem track.
  const both = waiting({
    ...removals,
    blocked: BLOCKED,
    issues: [{ id: 'i1', side: 'destination', kind: 'unavailable', position: 0, candidates: [] }],
  })
  const mixed = await seen(both)
  assert.equal(mixed.kind, 'decisions_waiting')
  assert.match(mixed.message, gone)
  const { cannot_apply_because } = (await callTool('get_decisions', { pair_id: 'a' }))
    .structuredContent!
  assert.match(String(cannot_apply_because), /Read `notes` before anyone removes a track/)
  // An entry a person replaced is to go all the same.
  assert.equal(emptiedNote({ ...both, removals: [{ ...song('t1'), replaced: true }] }), '')
  const usual = await seen(waiting({}))
  assert.match(usual.message, /ready to apply/)
  assert.doesNotMatch(usual.message + usual.notes, asked)
})

test('a playlist that is gone is a matter for the person', () => {
  const { actor, next } = checkFailure(
    'Apple Music could not find that playlist or track. It may have been deleted. Select Check now to see the current list.',
  )
  assert.equal(actor, 'user')
  assert.match(next, /still exist/)
})

test('a search of the log says when it gives only the last of the lines', async () => {
  const log = path.join(process.env.CONFIG_DIR!, 'logs', 'downloader.log')
  await fs.mkdir(path.dirname(log), { recursive: true })
  const lines = Array.from({ length: 300 }, (_, n) => `gamdl | Error downloading ${n}\nother`)
  await fs.writeFile(log, `${lines.join('\n')}\n`)
  try {
    const ask = async (args: Json) => (await callTool('read_log', args)).content[0].text.split('\n')
    const some = await ask({ contains: 'error downloading' })
    assert.equal(some[0], 'The last 80 of 300 lines with this text:')
    assert.equal(some.length, 81)
    assert.match(some[80], /downloading 299$/)
    const all = await ask({ contains: 'downloading 29', lines: 400 })
    assert.deepEqual([all.length, /The last/.test(all[0])], [11, false])
    // As many as asked for is all of them.
    assert.match((await ask({ contains: 'downloading 29', lines: 11 }))[0], /^gamdl/)
  } finally {
    await fs.rm(log)
  }
})

test('no tool sends an agent round in a circle for a playlist that is gone', async () => {
  await saveState({ pairs: [pair()], plans: [], events: [] })
  const { factory } = services({})
  const missing = async (...args: Parameters<typeof factory>) => ({
    ...(await factory(...args)),
    tracks: async () => {
      throw new ServiceError(
        'Apple Music could not find that playlist or track. It may have been deleted. Select Check now to see the current list.',
        404,
      )
    },
  })
  const checked = await callTool('check_sync', { pair_id: 'a' }, missing as typeof factory)
  assert.equal(checked.isError, true)
  const said =
    /could not find that playlist or track\. It may have been deleted\. Ask the person whether both playlists still exist/
  assert.match(checked.content[0].text, said)
  assert.doesNotMatch(checked.content[0].text, /current list/)
  const { message } = (await callTool('get_decisions', { pair_id: 'a' })).structuredContent!
  assert.match(String(message), said)
  const issues = (await callTool('get_status', {})).structuredContent!.issues as Array<{
    kind: string
    actor: string
    message: string
  }>
  const failed = issues.find((item) => item.kind === 'sync_check_failed')!
  assert.equal(failed.actor, 'user')
  assert.doesNotMatch(failed.message, /check_sync|Check now/)
})

test('an agent is told which track an apply had to leave out', async () => {
  const song1 = { id: '1', title: 'Song', artist: 'A' }
  const plan = {
    ...planOf({ additions: [{ source: song1, candidates: [] }] }),
    state: 'pending' as const,
  }
  await saveState({ pairs: [pair()], plans: [plan], events: [] })
  const { describeApplied } = await import('../lib/mcp/tools.ts')
  const missed = '“Song” was not added, because YouTube Music no longer has it.'
  const { next } = await describeApplied({ added: 0, removed: 0, left: 1, missed }, 'a')
  assert.equal(next, `${missed} Call get_decisions to see what is still waiting.`)
  // It has no other recording: the useful step is a search, not skip_track.
  const notes = (await callTool('get_decisions', { pair_id: 'a' })).structuredContent!
    .notes as string[]
  assert.match(notes.join(' '), /with no candidates .* call search_recordings before/)
  const reasonOf = (reason: string) =>
    describePlan(pair(), {
      ...plan,
      additions: [{ source: song1, candidates: [], reason }],
    }).additions[0].reason
  const gone = 'YouTube Music no longer has the recording “Song”'
  assert.deepEqual([reasonOf(gone), reasonOf('No recording found')], [gone, undefined])
  // One that was searched for already is not searched for again: the person is asked.
  const after = describePlan(pair(), {
    ...plan,
    additions: [{ source: song1, candidates: [], searched: true }],
  }).notes.join(' ')
  assert.match(after, /was searched for already, .* Ask the person for other words/)
  assert.doesNotMatch(after, /call search_recordings/)
  // Of several, each row says which it is, and both notes name that field.
  const mixed = describePlan(pair(), {
    ...plan,
    additions: [
      { source: song1, candidates: [], searched: true },
      { source: { ...song1, id: '2' }, candidates: [] },
    ],
  })
  assert.deepEqual(
    mixed.additions.map((item) => item.searched),
    [true, undefined],
  )
  assert.match(mixed.notes.join(' '), /no `searched: true`, call .* with `searched: true` was/)
  // Not where nothing can be searched for today, and not for one with candidates.
  const quiet = (extra: Partial<Plan>) =>
    describePlan(pair(), { ...plan, ...extra }).notes.join(' ')
  const later = { source: song1, candidates: [], reason: 'Not searched yet' }
  assert.doesNotMatch(quiet({ additions: [later] }), /search_recordings/)
  assert.match(quiet({ additions: [later] }), /^1 of the .* was not searched for.* for it\.$/)
  assert.match(
    quiet({ additions: [later, later] }),
    /^2 of the .* were not searched for.* for them\.$/,
  )
  const found = [{ source: song1, candidates: [{ ...song1, id: 'x' }] }]
  assert.doesNotMatch(quiet({ additions: found }), /search_recordings/)
  // Also when the playlist could not be read again.
  await saveState({ pairs: [pair()], plans: [{ ...plan, state: 'failed' }], events: [] })
  const unread = await describeApplied({ added: 0, removed: 0, left: 1, missed }, 'a')
  assert.match(unread.next!, /^“Song” was not added.* The playlist could not be read again/)
})

test('a refused replacement tells an agent how to go on', () => {
  const said = forAgent(
    'Could not replace “Beta”. YouTube Music no longer has that recording, so the playlist was not changed. Choose another recording, or search for one.',
  )
  assert.match(said, /not changed\. Call get_decisions for the new plan_id .* find_replacements/)
  // Nothing is left to choose from.
  const none = forAgent(
    'YouTube Music no longer has that recording, so the playlist was not changed.',
  )
  assert.match(none, /not changed\. No other recording is listed\. .* find_replacements/)
})

test('read_log removes credentials before matching, including in old logs', async () => {
  const file = path.join(directory, 'logs', 'downloader.log')
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(
    file,
    [
      'gamdl | WEBUI_PASSWORD=sample-private',
      'gamdl | verification code: sample-private',
      'gamdl | Two-factor authentication code: sample-private',
      '{"developerToken":"sample-private"}',
      '{"musicUserToken":"sample-private"}',
      'gamdl | Disk full',
      '',
    ].join('\n'),
  )
  try {
    const raw = (await callTool('read_log', {})).content[0].text
    assert.doesNotMatch(raw, /sample-private/)
    assert.match(raw, /Disk full/)
    const match = await callTool('read_log', { contains: 'sample-private' })
    assert.match(match.content[0].text, /None of the last/)
  } finally {
    await fs.rm(file)
  }
})

test('manual playlist URLs keep status and omit query data from MCP and UI output', async () => {
  const { buildPlaylistViews } = await import('../lib/store.ts')
  const playlistFile = path.join(directory, 'playlists.txt')
  const statusFile = path.join(directory, 'playlist-status.json')
  const clean = 'https://music.apple.com/library/playlist/p.AbC'
  const raw = clean + '?token=sample-private#sample-fragment'
  const status = { [raw]: { name: 'Original name', status: 'failed', lastError: 'Disk full' } }
  await fs.writeFile(playlistFile, raw + '\n')
  await fs.writeFile(statusFile, JSON.stringify(status))
  try {
    await saveState({ pairs: [], plans: [], events: [] })
    const [view] = await buildPlaylistViews(path.join(directory, 'playlists'))
    assert.deepEqual([view.url, view.name, view.status], [clean, 'Original name', 'failed'])
    for (const name of ['list_playlists', 'get_status']) {
      const result = await callTool(name, {})
      assert.doesNotMatch(JSON.stringify(result), /sample-private|sample-fragment/)
      assert.ok(result.content[0].text.includes(clean))
    }
    assert.equal(await fs.readFile(playlistFile, 'utf8'), raw + '\n')
    assert.deepEqual(JSON.parse(await fs.readFile(statusFile, 'utf8')), status)
  } finally {
    await fs.rm(playlistFile)
    await fs.rm(statusFile)
  }
})
