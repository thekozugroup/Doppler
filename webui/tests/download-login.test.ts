import assert from 'node:assert/strict'
import { once } from 'node:events'
import fs from 'node:fs/promises'
import { createServer, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test, type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { DownloadLogin, handleLogin, secureOrigin } from '../lib/download-login.ts'

const id = 'a'.repeat(64)
const other = 'b'.repeat(64)
const start = {
  action: 'start',
  id,
  email: 'demo@example.invalid',
  password: 'sample-private-value',
}
const code = { action: 'code', id, code: '835290' }
const headers = {
  'content-type': 'application/json',
  'x-doppler-account': '1',
  'sec-fetch-site': 'same-origin',
  host: 'localhost:3000',
  origin: 'http://localhost:3000',
}
const request = (
  body: unknown,
  extra: Record<string, string> = {},
  query = '',
  signal?: AbortSignal,
) =>
  new Request('http://localhost:3000/api/account' + query, {
    method: 'POST',
    headers: { ...headers, ...extra },
    signal,
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })
const owner = async () => true
async function send(relay: DownloadLogin, body: unknown, expected: string, status = 200) {
  const response = await handleLogin(request(body), owner, relay)
  assert.equal(response.status, status)
  assert.match(response.headers.get('cache-control')!, /no-store/)
  assert.deepEqual(await response.json(), { state: expected })
}

async function server(t: TestContext, handler: (socket: Socket) => void, lifetime = 120_000) {
  const dir = await fs.mkdtemp(path.join(tmpdir(), 'doppler-owner-'))
  const file = path.join(dir, 'auth.sock')
  const clients = new Set<Socket>()
  const listener = createServer((socket) => {
    clients.add(socket)
    socket.on('error', () => socket.destroy())
    socket.once('close', () => clients.delete(socket))
    handler(socket)
  })
  listener.listen(file)
  await once(listener, 'listening')
  await fs.chmod(file, 0o600)
  t.after(async () => {
    for (const client of clients) client.destroy()
    listener.close()
    await fs.rm(dir, { force: true, recursive: true })
  })
  return { relay: new DownloadLogin(file, lifetime), dir, file }
}

test('owner-only endpoint rejects non-browser requests, extra URL data and unauthenticated access before reading the body', async () => {
  const relay = new DownloadLogin('/missing/test.sock')
  for (const req of [
    request(start, { 'sec-fetch-site': 'same-site' }),
    request(start, { origin: 'https://example.invalid' }),
    request(start, { host: 'bad.invalid' }),
    request(start, { 'x-forwarded-host': 'outside.invalid' }),
    request(start, { 'content-type': 'text/plain' }),
    request(start, { 'x-doppler-account': '' }),
    request(start, {}, '?code=private'),
    request(start),
  ]) {
    const response = await handleLogin(req, async () => false, relay)
    assert.ok([400, 403].includes(response.status))
    assert.equal(req.bodyUsed, false)
    assert.doesNotMatch(await response.text(), /sample-private-value|example\.invalid|835290/)
  }
  await send(relay, { action: 'check' }, 'unavailable')
})

test('an accepted address is loopback or the exact HTTPS origin behind the configured proxy', () => {
  const oldBase = process.env.WEBUI_BASE_URL,
    oldTrust = process.env.WEBUI_TRUST_PROXY
  try {
    process.env.WEBUI_BASE_URL = 'https://doppler.example.invalid'
    delete process.env.WEBUI_TRUST_PROXY
    const allowed = (origin: string, extra: Record<string, string> = {}) =>
      secureOrigin(new Headers({ ...headers, host: new URL(origin).host, origin, ...extra }))
    for (const host of ['localhost', '127.0.0.1', '[::1]'])
      assert.ok(allowed('http://' + host + ':3000'))
    for (const origin of [
      'http://localhost.other',
      'http://nas',
      'http://192.0.2.1',
      'https://other.example.invalid',
      'http://doppler.example.invalid',
      'https://doppler.example.invalid:444',
    ])
      assert.ok(!allowed(origin, { 'x-forwarded-proto': 'https' }))
    const https = process.env.WEBUI_BASE_URL
    const forwarded = {
      'x-forwarded-proto': 'https',
      'x-forwarded-host': 'doppler.example.invalid',
    }
    assert.ok(!allowed(https))
    assert.ok(allowed(https, forwarded))
    assert.ok(!allowed(https, { ...forwarded, host: 'webui:3000' }))
    process.env.WEBUI_TRUST_PROXY = '1'
    assert.ok(allowed(https, { ...forwarded, host: 'webui:3000' }))
    assert.ok(!allowed(https, { ...forwarded, host: 'webui:3000', 'x-forwarded-proto': 'http' }))
    assert.ok(!allowed(https, { ...forwarded, 'x-forwarded-host': 'other.invalid' }))
    assert.ok(!secureOrigin(new Headers({ ...headers, origin: 'null' })))
  } finally {
    if (oldBase === undefined) delete process.env.WEBUI_BASE_URL
    else process.env.WEBUI_BASE_URL = oldBase
    if (oldTrust === undefined) delete process.env.WEBUI_TRUST_PROXY
    else process.env.WEBUI_TRUST_PROXY = oldTrust
  }
})

test('invalid credential frames and raw provider errors are never returned or forwarded', async (t) => {
  const { relay } = await server(t, () => assert.fail('connected'))
  for (const value of [
    { ...start, id: 'no' },
    { ...start, password: '' },
    { ...start, email: 'bad' },
    { ...start, password: 'a\nb' },
    { ...start, password: 'x'.repeat(11000) },
    { ...code, code: 'ABCDEF' },
    { action: 'get' },
    'sample-private-value{',
    null,
    [],
    42,
  ])
    await send(relay, value, 'invalid', 400)
})

test('only a private socket and directory owned by the service can receive credentials', async (t) => {
  const { file, dir, relay } = await server(t, () => assert.fail('connected'))
  await send(relay, { action: 'check' }, 'ready')
  await fs.chmod(file, 0o660)
  await send(relay, start, 'unavailable')
  await fs.chmod(file, 0o600)
  await fs.chmod(dir, 0o755)
  await send(relay, start, 'unavailable')
  await fs.chmod(dir, 0o700)
  await fs.symlink(file, path.join(dir, 'link'))
  await send(new DownloadLogin(path.join(dir, 'link')), start, 'unavailable')
})

function challenge(socket: Socket) {
  socket.once('data', (op) => {
    assert.equal(String(op), 'S')
    socket.write('R')
    socket.once('data', (data) => {
      assert.deepEqual(JSON.parse(String(data)), [start.email, start.password])
      socket.write('2')
      socket.once('data', (data) => {
        assert.equal(String(data), '835290\n')
        socket.end('+')
      })
    })
  })
}

test('a second window cannot take over, cancel, replay or observe a verification challenge', async (t) => {
  const { relay } = await server(t, challenge)
  await send(relay, start, 'code')
  await send(relay, { ...start, id: other }, 'busy')
  await send(relay, { ...code, id: other }, 'expired')
  await send(relay, { action: 'cancel', id: other }, 'expired')
  await send(relay, code, 'signed-in')
  await send(relay, code, 'expired')
  await send(relay, start, 'code')
  await send(relay, { action: 'cancel', id }, 'cancelled')
  await send(relay, code, 'expired')
})

test('verification expires and a disconnected browser leaves no usable challenge', async (t) => {
  const { relay } = await server(t, challenge, 25)
  await send(relay, start, 'code')
  await delay(65)
  await send(relay, code, 'expired')
  const controller = new AbortController()
  controller.abort()
  const response = await handleLogin(request(start, {}, '', controller.signal), owner, relay)
  assert.deepEqual(await response.json(), { state: 'unavailable' })
})

test('one-step sign-in and logout send only the requested operation and static results', async (t) => {
  const { relay } = await server(t, (socket) =>
    socket.once('data', (op) => {
      if (String(op) === 'L') {
        socket.end('+')
        return
      }
      assert.equal(String(op), 'S')
      socket.write('R')
      socket.once('data', () => socket.end('+'))
    }),
  )
  await send(relay, start, 'signed-in')
  await send(relay, { action: 'logout', id }, 'signed-out')
})

test('the downloader must accept the request before the password is sent', async (t) => {
  const replies = ['B', 'A', '+', 'U', 'private-provider-message']
  const { relay } = await server(t, (socket) =>
    socket.once('data', (op) => {
      assert.equal(String(op), 'S')
      socket.end(replies.shift()!)
    }),
  )
  for (const expected of ['busy', 'signed-in', 'unavailable', 'unavailable', 'unavailable'])
    await send(relay, start, expected)
})

test('repeated unsuccessful logins are held for ten minutes', async (t) => {
  let seen = 0
  const { relay } = await server(t, (socket) =>
    socket.once('data', () => {
      seen++
      socket.write('R')
      socket.once('data', () => socket.end('F'))
    }),
  )
  for (let i = 0; i < 5; i++) await send(relay, start, 'failed')
  await send(relay, start, 'limited')
  assert.equal(seen, 5)
  t.mock.method(Date, 'now', () => Number.MAX_SAFE_INTEGER)
  await send(relay, start, 'failed')
  assert.equal(seen, 6)
})
