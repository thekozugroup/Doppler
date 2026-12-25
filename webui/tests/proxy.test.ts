import { beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import fsp from 'fs/promises'
import os from 'os'
import path from 'path'
import { pathToFileURL } from 'url'
import { checkSignIn } from '../lib/sign-in.ts'

// next/server cannot be resolved by Node's loader outside a Next build, so the
// real middleware.ts is loaded with that single import replaced by a stub. The
// code under test is the shipped file itself, not a copy of it — a copy would
// keep passing after someone changed the original.
const SOURCE = new URL('../proxy.ts', import.meta.url)
const RUNTIME_IMPORT = "import { NextResponse } from 'next/server'"
const TYPE_IMPORT = "import type { NextRequest } from 'next/server'"

const STUB = `const NextResponse = {
  next: () => { const set = {}; return { status: 200, body: null, headers: {}, set, cookies: { set: (name, value) => { set[name] = value } } } },
  json: (body, init = {}) => ({ status: init.status ?? 200, body, headers: init.headers ?? {} }),
  redirect: (url) => ({ status: 307, body: null, location: String(url), headers: {}, cookies: { set: (name, value) => { (globalThis).__setCookie = { name, value } } } }),
}
type NextRequest = {
  method: string
  headers: Headers
  nextUrl: URL & { clone(): URL }
  cookies: { get(name: string): { value: string } | undefined }
}`

const source = await fsp.readFile(SOURCE, 'utf-8')
assert.ok(source.includes(RUNTIME_IMPORT), 'proxy.ts no longer imports NextResponse as expected')
assert.ok(
  source.includes(TYPE_IMPORT),
  'proxy.ts no longer imports the NextRequest type as expected',
)

const sandbox = await fsp.mkdtemp(path.join(os.tmpdir(), 'gamdl-middleware-'))
// The key that signs session cookies is kept here.
process.env.CONFIG_DIR = sandbox
await fsp.writeFile(path.join(sandbox, 'package.json'), '{"type":"module"}', 'utf-8')
const patched = path.join(sandbox, 'proxy.ts')
await fsp.writeFile(patched, source.replace(RUNTIME_IMPORT, STUB).replace(TYPE_IMPORT, ''), 'utf-8')

const {
  proxy: middleware,
  config,
  hostAllowed,
  clearFailures,
  clientOf,
  sessionValue,
  attempt,
  noteFailure,
  lockedFor,
  timingSafeEqual,
} = await import(pathToFileURL(patched).href)
// Wrong credentials in one test must not lock out the next.
beforeEach(() => clearFailures('direct'))

function requestFor(
  url: string,
  headers: Record<string, string> = {},
  cookies: Record<string, string> = {},
) {
  const parsed = new URL(url)
  // NextURL supports clone(); a plain URL does not, and the sign-in redirect
  // path needs it.
  const nextUrl = Object.assign(parsed, {
    clone: () => Object.assign(new URL(url), { clone: () => new URL(url) }),
  })
  return {
    method: 'GET',
    // A browser always names the host it asked for.
    headers: new Headers({ host: parsed.host, ...headers }),
    nextUrl,
    cookies: {
      get: (name: string) => (name in cookies ? { value: cookies[name] } : undefined),
    },
  }
}

function basic(credentials: string, encoding: BufferEncoding = 'utf-8'): Record<string, string> {
  return { authorization: `Basic ${Buffer.from(credentials, encoding).toString('base64')}` }
}

/** Run `fn` with the auth variables set to `vars` and nothing else. */
async function withAuth<T>(
  vars: Record<string, string | undefined>,
  fn: () => Promise<T> | T,
): Promise<T> {
  const names = ['WEBUI_AUTH_TOKEN', 'WEBUI_USERNAME', 'WEBUI_PASSWORD', 'MCP_AUTH_TOKEN']
  const saved = names.map((name) => [name, process.env[name]] as const)
  for (const name of names) {
    const value = vars[name]
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }
  try {
    return await fn()
  } finally {
    for (const [name, previous] of saved) {
      if (previous === undefined) delete process.env[name]
      else process.env[name] = previous
    }
  }
}

test('with nothing configured every request passes', async () => {
  await withAuth({}, async () => {
    const response = await middleware(requestFor('http://ui/settings'))
    assert.equal(response.status, 200)
  })
})

test('a bearer token is accepted and a wrong one is not', async () => {
  await withAuth({ WEBUI_AUTH_TOKEN: 's3cret' }, async () => {
    const ok = await middleware(
      requestFor('http://ui/api/status', { authorization: 'Bearer s3cret' }),
    )
    assert.equal(ok.status, 200)
    const wrong = await middleware(
      requestFor('http://ui/api/status', { authorization: 'Bearer nope' }),
    )
    assert.equal(wrong.status, 401)
    const none = await middleware(requestFor('http://ui/api/status'))
    assert.equal(none.status, 401)
  })
})

test('the log stream accepts a session cookie or a header and refuses URL credentials', async () => {
  await withAuth({ WEBUI_AUTH_TOKEN: 'sample-web' }, async () => {
    const url = 'http://ui/api/logs/stream'
    assert.equal((await middleware(requestFor(url + '?token=sample-web'))).status, 401)
    assert.equal(
      (await middleware(requestFor(url, { authorization: 'Bearer sample-web' }))).status,
      200,
    )
    const cookie = { gamdl_session: await sessionValue() }
    assert.equal((await middleware(requestFor(url, {}, cookie))).status, 200)
  })
})

test('a separate MCP token only opens the tool endpoint and cannot turn on writes', async () => {
  await withAuth({ WEBUI_AUTH_TOKEN: 'sample-web', MCP_AUTH_TOKEN: 'sample-agent' }, async () => {
    const agent = { authorization: 'Bearer sample-agent' }
    const owner = { authorization: 'Bearer sample-web' }
    const ask = (path: string, headers: Record<string, string>) =>
      middleware({ ...requestFor('http://ui' + path, headers), method: 'POST' })
    const accepted = await ask('/api/mcp', agent)
    assert.equal(accepted.status, 200)
    assert.deepEqual(accepted.set, {})
    for (const route of [
      '/api/mcp/settings',
      '/api/bridge',
      '/api/status',
      '/settings',
      '/account',
    ]) {
      assert.equal((await ask(route, agent)).status, 401)
      assert.equal((await ask(route, owner)).status, 200)
    }
    assert.equal((await ask('/api/mcp', owner)).status, 401)
    assert.equal((await ask('/api/mcp', {})).status, 401)
  })
})

test('a shared or missing web login cannot be mistaken for an isolated MCP token', async () => {
  for (const web of [undefined, 'sample-agent'])
    await withAuth({ WEBUI_AUTH_TOKEN: web, MCP_AUTH_TOKEN: 'sample-agent' }, async () => {
      const result = await middleware(
        requestFor('http://ui/api/mcp', { authorization: 'Bearer sample-agent' }),
      )
      assert.equal(result.status, 503)
      assert.doesNotMatch(JSON.stringify(result), /sample-agent/)
    })
})

test('basic auth accepts the configured credentials', async () => {
  await withAuth({ WEBUI_USERNAME: 'admin', WEBUI_PASSWORD: 'hunter2' }, async () => {
    const ok = await middleware(requestFor('http://ui/', basic('admin:hunter2')))
    assert.equal(ok.status, 200)
    const wrongPass = await middleware(requestFor('http://ui/', basic('admin:hunter3')))
    assert.equal(wrongPass.status, 401)
    const wrongUser = await middleware(requestFor('http://ui/', basic('root:hunter2')))
    assert.equal(wrongUser.status, 401)
  })
})

test('basic auth decodes UTF-8, which is what browsers send', async () => {
  // atob alone yields Latin-1, so these credentials could never authenticate.
  await withAuth({ WEBUI_USERNAME: 'jörg', WEBUI_PASSWORD: 'pässwörd🎵' }, async () => {
    const ok = await middleware(requestFor('http://ui/', basic('jörg:pässwörd🎵')))
    assert.equal(ok.status, 200)
  })
})

test('basic auth: a password with a colon keeps everything after the first one', async () => {
  await withAuth({ WEBUI_USERNAME: 'admin', WEBUI_PASSWORD: 'a:b:c' }, async () => {
    const ok = await middleware(requestFor('http://ui/', basic('admin:a:b:c')))
    assert.equal(ok.status, 200)
  })
})

test('basic auth: Latin-1 credentials are rejected, as the 401 advertises', async () => {
  await withAuth({ WEBUI_USERNAME: 'admin', WEBUI_PASSWORD: 'pässwörd' }, async () => {
    const response = await middleware(requestFor('http://ui/', basic('admin:pässwörd', 'latin1')))
    assert.equal(response.status, 401)
  })
})

test('basic auth: malformed input is a 401, never a crash', async () => {
  await withAuth({ WEBUI_USERNAME: 'admin', WEBUI_PASSWORD: 'hunter2' }, async () => {
    const notBase64 = await middleware(
      requestFor('http://ui/', { authorization: 'Basic !!!not base64!!!' }),
    )
    assert.equal(notBase64.status, 401)
    const noColon = await middleware(requestFor('http://ui/', basic('adminhunter2')))
    assert.equal(noColon.status, 401)
  })
})

test('the 401 asks for credentials in UTF-8 when basic auth is configured', async () => {
  await withAuth({ WEBUI_USERNAME: 'admin', WEBUI_PASSWORD: 'hunter2' }, async () => {
    const response = await middleware(requestFor('http://ui/'))
    assert.equal(response.headers['WWW-Authenticate'], 'Basic realm="Doppler", charset="UTF-8"')
  })

  // A token-only deployment must not trigger a browser password prompt.
  await withAuth({ WEBUI_AUTH_TOKEN: 's3cret' }, async () => {
    const response = await middleware(requestFor('http://ui/'))
    assert.equal(response.status, 401)
    assert.equal('WWW-Authenticate' in response.headers, false)
  })
})

test('the matcher leaves /api/health public for the container healthcheck', async () => {
  const matcher = new RegExp(`^${config.matcher[0]}$`)
  assert.equal(matcher.test('/api/health'), false)
  // Everything else stays gated.
  assert.equal(matcher.test('/api/settings'), true)
  assert.equal(matcher.test('/api/logs/stream'), true)
  assert.equal(matcher.test('/settings'), true)
  assert.equal(matcher.test('/'), true)
  assert.equal(matcher.test('/_next/static/chunks/main.js'), false)
})

test('the matcher leaves out a path and what is under it, not every path that starts the same', () => {
  const matcher = new RegExp(`^${config.matcher[0]}$`)
  // Left out: these check the request themselves, or are public files.
  for (const open of [
    '/sign-in',
    '/sign-in/',
    '/sign-in/submit',
    '/sign-in/out',
    // The forms Next may ask for the page's data in.
    '/sign-in.rsc',
    '/sign-in.segments/_tree.segment.rsc',
    '/api/health',
    '/api/health/',
    '/_next/static/chunks/main.js',
    '/_next/image',
    '/favicon.ico',
    '/icon.svg',
  ])
    assert.equal(matcher.test(open), false, open)
  // A path that only starts like one of them goes through the proxy.
  for (const gated of [
    '/sign-in-x',
    '/sign-in-x/api/settings',
    '/sign-inx',
    '/sign-in.txt',
    '/sign-in.rscx',
    '/sign-in.rsc/api/settings',
    '/api/healthx',
    '/api/health-check/x',
    '/_next/staticx/a.js',
    '/_next/imagex',
    '/favicon.icox',
    '/favicon.ico/api/settings',
    '/faviconxico',
    '/icon.svg/x',
    '/iconxsvg',
    '/api/settings',
    '/',
  ])
    assert.equal(matcher.test(gated), true, gated)
})

// --------------------------------------------------------------------------
// Browser sign-in flow
//
// A browser cannot attach an Authorization header to a document request, and
// EventSource cannot attach one at all. Without a cookie path, setting
// WEBUI_AUTH_TOKEN made the UI unreachable from a browser.
// --------------------------------------------------------------------------

test('a valid session cookie is accepted', async () => {
  process.env.WEBUI_AUTH_TOKEN = 'sekret'
  const response = await middleware(
    requestFor('http://host/api/status', {}, { gamdl_session: await sessionValue() }),
  )
  assert.equal(response.status, 200)
})

test('the session cookie is not the token, and stops working when the token changes', async () => {
  process.env.WEBUI_AUTH_TOKEN = 'sekret'
  const value = await sessionValue()
  assert.match(value, /^[0-9a-f]{64}$/)
  const raw = await middleware(
    requestFor('http://host/api/status', {}, { gamdl_session: 'sekret' }),
  )
  assert.equal(raw.status, 401)
  process.env.WEBUI_AUTH_TOKEN = 'changed'
  assert.notEqual(await sessionValue(), value)
  const stale = await middleware(requestFor('http://host/api/status', {}, { gamdl_session: value }))
  assert.equal(stale.status, 401)
  // The key is kept beside the settings, readable by the owner only.
  const stat = await fsp.stat(path.join(sandbox, '.session-key'))
  assert.equal(stat.mode & 0o077, 0)
})

test('a stale cookie on a page request leads to sign-in and is dropped, however often', async () => {
  process.env.WEBUI_AUTH_TOKEN = 'sekret'
  for (let visit = 0; visit < 15; visit++) {
    const response = await middleware(
      requestFor('http://host/settings', { accept: 'text/html' }, { gamdl_session: 'old' }),
    )
    assert.equal(response.status, 307)
  }
  assert.deepEqual((globalThis as { __setCookie?: unknown }).__setCookie, {
    name: 'gamdl_session',
    value: '',
  })
})

test('a wrong session cookie is rejected', async () => {
  process.env.WEBUI_AUTH_TOKEN = 'sekret'
  const response = await middleware(
    requestFor('http://host/api/status', {}, { gamdl_session: 'nope' }),
  )
  assert.equal(response.status, 401)
})

test('an unauthenticated page request is sent to the sign-in page', async () => {
  process.env.WEBUI_AUTH_TOKEN = 'sekret'
  const response = await middleware(requestFor('http://host/settings', { accept: 'text/html' }))
  assert.equal(response.status, 307)
  assert.match(response.location, /\/sign-in/)
  assert.match(response.location, /next=%2Fsettings/)
})

test('an unauthenticated API request still gets a JSON 401, not a redirect', async () => {
  // Redirecting fetch() to an HTML page would surface as a JSON parse error.
  process.env.WEBUI_AUTH_TOKEN = 'sekret'
  const response = await middleware(
    requestFor('http://host/api/status', { accept: 'application/json' }),
  )
  assert.equal(response.status, 401)
  assert.match(response.body.error, /^Sign-in required/)
})

test('the sign-in page itself is reachable while signed out', () => {
  const pattern = new RegExp(config.matcher[0].replace(/^\/\(/, '^/(').replace(/\)$/, ')$'))
  assert.equal(pattern.test('/sign-in'), false)
})

test('?token= does not authenticate an ordinary page request', async () => {
  // Query strings leak into proxy logs, browser history and Referer headers.
  // The sign-in page covers this case without ever putting the secret in a URL.
  process.env.WEBUI_AUTH_TOKEN = 'sekret'
  const response = await middleware(
    requestFor('http://host/?token=sekret', { accept: 'text/html' }),
  )
  assert.equal(response.status, 307)
  assert.match(response.location, /\/sign-in/)
  assert.doesNotMatch(response.location, /sekret/)
})

test('?token= does not authenticate an ordinary API request', async () => {
  process.env.WEBUI_AUTH_TOKEN = 'sekret'
  const response = await middleware(requestFor('http://host/api/status?token=sekret'))
  assert.equal(response.status, 401)
})

test('a cross-site POST is refused before authentication is even considered', async () => {
  // The session cookie is attached automatically, so without this any page the
  // user visits could POST to /api/settings on their behalf.
  delete process.env.WEBUI_AUTH_TOKEN
  const response = await middleware({
    ...requestFor('http://host/api/settings'),
    method: 'POST',
    headers: new Headers({ 'sec-fetch-site': 'cross-site' }),
  })
  assert.equal(response.status, 403)
})

test('another site cannot have the services asked for their playlists', async () => {
  delete process.env.WEBUI_AUTH_TOKEN
  const from = async (url: string, site: string) =>
    (
      await middleware({
        ...requestFor(url),
        headers: new Headers({ host: 'localhost', 'sec-fetch-site': site }),
      })
    ).status
  const list = 'http://localhost/api/bridge?playlists=youtube'
  assert.equal(await from(list, 'cross-site'), 403)
  assert.equal(await from(list, 'same-origin'), 200)
  // Over http to a LAN address a browser sends no Sec-Fetch-Site, and no Origin
  // for a plain read, so only the page's own header tells it apart.
  const bare = async (extra: Record<string, string>) =>
    (
      await middleware({
        ...requestFor('http://192.168.1.20:3000/api/bridge?playlists=youtube'),
        headers: new Headers({ host: '192.168.1.20:3000', ...extra }),
      })
    ).status
  assert.equal(await bare({ referer: 'http://elsewhere.example/' }), 403)
  assert.equal(await bare({ 'x-requested-with': 'gamdl' }), 200)
  assert.equal(await bare({ authorization: 'Bearer x' }), 200)
  // A saved password is added by the browser, whoever asks.
  assert.equal(await bare({ authorization: 'Basic dXNlcjpwYXNz' }), 403)
  // The header does not make up for an Origin that names another site.
  assert.equal(await bare({ origin: 'http://elsewhere.example', 'x-requested-with': 'gamdl' }), 403)
  // Reading what is saved asks no service, and the other page cannot read the answer.
  assert.equal(await from('http://localhost/api/bridge', 'cross-site'), 200)
})

test('a same-origin POST is allowed through', async () => {
  delete process.env.WEBUI_AUTH_TOKEN
  const response = await middleware({
    ...requestFor('http://host/api/settings'),
    method: 'POST',
    headers: new Headers({ host: 'host', 'sec-fetch-site': 'same-origin' }),
  })
  assert.equal(response.status, 200)
})

test('a non-browser client that sends neither signal is allowed through', async () => {
  // curl and scripts send no Origin and no Sec-Fetch-Site; refusing them would
  // break every automation against this API.
  delete process.env.WEBUI_AUTH_TOKEN
  const response = await middleware({ ...requestFor('http://host/api/sync'), method: 'POST' })
  assert.equal(response.status, 200)
})

test('without a sign-in, a request under an outside host name is refused', async () => {
  await withAuth({}, async () => {
    // What a DNS-rebinding page looks like: same-origin, but under its own name.
    const rebound = requestFor('http://evil.example:3000/api/bridge', {
      host: 'evil.example:3000',
      origin: 'http://evil.example:3000',
    })
    assert.equal((await middleware(rebound)).status, 421)
    for (const host of ['192.168.1.20:3000', 'localhost:3000', 'nas', 'nas.local', '[::1]:3000'])
      assert.equal(
        (await middleware(requestFor('http://x/api/bridge', { host }))).status,
        200,
        host,
      )
  })
})
test('hosts the owner names are served, and a sign-in makes the check unnecessary', async () => {
  const saved = [process.env.WEBUI_ALLOWED_HOSTS, process.env.WEBUI_BASE_URL]
  try {
    assert.equal(hostAllowed('music.example.com'), false)
    process.env.WEBUI_ALLOWED_HOSTS = 'Music.Example.com, other.example'
    assert.equal(hostAllowed('music.example.com:8443'), true)
    assert.equal(hostAllowed('evil.example'), false)
    process.env.WEBUI_ALLOWED_HOSTS = '*'
    assert.equal(hostAllowed('evil.example'), true)
    delete process.env.WEBUI_ALLOWED_HOSTS
    process.env.WEBUI_BASE_URL = 'https://tunes.example.org'
    assert.equal(hostAllowed('tunes.example.org'), true)
    assert.equal(hostAllowed(null), false)
  } finally {
    for (const [index, name] of ['WEBUI_ALLOWED_HOSTS', 'WEBUI_BASE_URL'].entries())
      if (saved[index] === undefined) delete process.env[name]
      else process.env[name] = saved[index]
  }
  await withAuth({ WEBUI_AUTH_TOKEN: 'secret' }, async () => {
    const request = requestFor('http://x/api/bridge', {
      host: 'music.example.com',
      authorization: 'Bearer secret',
    })
    assert.equal((await middleware(request)).status, 200)
  })
})
test('after a run of wrong credentials none is checked, and a signed-in browser is not kept out', async () => {
  await withAuth({ WEBUI_AUTH_TOKEN: 'secret' }, async () => {
    const wrong = (extra: Record<string, string> = {}) =>
      middleware(requestFor('http://x/api/bridge', { authorization: 'Bearer nope', ...extra }))
    for (let attempt = 0; attempt < 10; attempt++) assert.equal((await wrong()).status, 401)
    const locked = await wrong()
    assert.equal(locked.status, 429)
    assert.ok(Number(locked.headers['Retry-After']) > 0)
    // A header anyone can write does not open a fresh count.
    assert.equal((await wrong({ 'x-forwarded-for': '203.0.113.9' })).status, 429)
    // During the wait even the right token is not looked at: otherwise a
    // guesser would ignore the refusals and watch for the one that works.
    const right = requestFor('http://x/api/bridge', { authorization: 'Bearer secret' })
    assert.equal((await middleware(right)).status, 429)
    // The owner's browser is signed in by cookie, and is never kept out.
    const signedIn = requestFor('http://x/api/bridge', {}, { gamdl_session: await sessionValue() })
    assert.equal((await middleware(signedIn)).status, 200)
    clearFailures('direct')
    assert.equal((await middleware(right)).status, 200)
    // A first visit without a credential is not an attempt.
    for (let visit = 0; visit < 15; visit++)
      assert.equal((await middleware(requestFor('http://x/api/bridge'))).status, 401)
  })
})
test('many wrong credentials sent at once are not all checked', async () => {
  await withAuth({ WEBUI_USERNAME: 'admin', WEBUI_PASSWORD: 'hunter2' }, async () => {
    const answers = await Promise.all(
      Array.from({ length: 200 }, () =>
        middleware(requestFor('http://x/api/bridge', basic('admin:no'))),
      ),
    )
    assert.equal(answers.filter((answer) => answer.status === 401).length, 10)
    assert.equal(answers.filter((answer) => answer.status === 429).length, 190)
  })
})

test('right credentials sent together are all let through, and leave no count behind', async () => {
  await withAuth({ WEBUI_AUTH_TOKEN: 'secret' }, async () => {
    const right = () =>
      middleware(requestFor('http://x/api/bridge', { authorization: 'Bearer secret' }))
    const answers = await Promise.all(Array.from({ length: 9 }, right))
    assert.ok(answers.every((answer) => answer.status === 200))
    // Nine wrong ones still fit before the wait starts.
    for (let attempt = 0; attempt < 9; attempt++)
      assert.equal(
        (await middleware(requestFor('http://x/api/bridge', { authorization: 'Bearer no' })))
          .status,
        401,
      )
    assert.equal((await right()).status, 200)
  })
})

test('once the wait is over, right credentials pass one after another and at once', async () => {
  await withAuth({ WEBUI_AUTH_TOKEN: 'secret' }, async () => {
    const right = () =>
      middleware(requestFor('http://x/api/mcp', { authorization: 'Bearer secret' }))
    // Ten wrong ones, made long enough ago that their wait is over.
    const then = Date.now() - 61_000
    for (let attempt = 0; attempt < 10; attempt++) noteFailure('direct', then)
    for (let call = 0; call < 3; call++) assert.equal((await right()).status, 200)
    const burst = await Promise.all(Array.from({ length: 40 }, right))
    assert.ok(burst.every((answer) => answer.status === 200))
    // One more wrong one starts the wait again, as documented.
    const wrong = requestFor('http://x/api/mcp', { authorization: 'Bearer no' })
    assert.equal((await middleware(wrong)).status, 401)
    assert.equal((await right()).status, 429)
  })
})

test('a count is forgotten ten minutes after the last wrong attempt, wait included', async () => {
  await withAuth({ WEBUI_AUTH_TOKEN: 'secret' }, async () => {
    const send = (token: string) =>
      middleware(requestFor('http://x/api/mcp', { authorization: `Bearer ${token}` }))
    // Ten wrong ones, the last of them ten and a half minutes ago.
    const long = Date.now() - 630_000
    for (let made = 0; made < 10; made++) noteFailure('direct', long)
    // One more wrong one is then the first of a new count, so nobody waits.
    assert.equal((await send('no')).status, 401)
    assert.equal((await send('secret')).status, 200)
    assert.equal(lockedFor('direct'), 0)

    // Nine and a half minutes ago is within the ten: the count goes on, and the wait starts again.
    clearFailures('direct')
    const recent = Date.now() - 570_000
    for (let made = 0; made < 10; made++) noteFailure('direct', recent)
    assert.equal((await send('secret')).status, 200)
    assert.equal((await send('no')).status, 401)
    assert.equal((await send('secret')).status, 429)

    // The ten minutes run from the last wrong attempt, not from the first.
    clearFailures('direct')
    const start = Date.now() - 900_000
    for (let made = 0; made < 9; made++) noteFailure('direct', start + made * 60_000)
    assert.equal((await send('no')).status, 401)
    assert.equal((await send('secret')).status, 429)
  })
})

test('senders with one wrong attempt each do not push out a sender that is waiting', () => {
  const now = Date.now()
  const names: string[] = ['waiting']
  try {
    for (let made = 0; made < 10; made++) noteFailure('waiting', now)
    assert.ok(lockedFor('waiting', now) > 0)
    // More senders than are kept, each with one wrong attempt.
    for (let sender = 0; sender < 6000; sender++) {
      names.push(`one-${sender}`)
      noteFailure(`one-${sender}`, now)
    }
    assert.ok(lockedFor('waiting', now) > 0)
    // It is the oldest of the others that went: the first is gone, the last is kept.
    // So nine more make ten for the last, and only nine for the first.
    for (let made = 0; made < 9; made++) {
      noteFailure('one-0', now)
      noteFailure('one-5999', now)
    }
    assert.ok(lockedFor('one-5999', now) > 0)
    assert.equal(lockedFor('one-0', now), 0)
    noteFailure('one-0', now)
    assert.ok(lockedFor('one-0', now) > 0)
    assert.ok(lockedFor('waiting', now) > 0)
  } finally {
    for (const name of names) clearFailures(name)
  }
})

test('a sender that is waiting is pushed out only when every sender kept is waiting', () => {
  const now = Date.now()
  const names: string[] = []
  try {
    for (let sender = 0; sender < 5000; sender++) {
      names.push(`held-${sender}`)
      for (let made = 0; made < 10; made++) noteFailure(`held-${sender}`, now + sender)
    }
    names.push('new')
    noteFailure('new', now + 5000)
    // The oldest wait made room; every other one still holds.
    assert.equal(lockedFor('held-0', now + 5000), 0)
    assert.ok(lockedFor('held-1', now + 5000) > 0)
    assert.ok(lockedFor('held-4999', now + 5000) > 0)
    // A wait that is over counts as not waiting, and goes before one that is not.
    names.push('later')
    noteFailure('later', now + 5000)
    assert.ok(lockedFor('held-1', now + 5000) > 0)
    noteFailure('new', now + 5000)
    // `new` was the one dropped, so this was its first attempt again: nine more to a wait.
    for (let made = 0; made < 8; made++) noteFailure('new', now + 5000)
    assert.equal(lockedFor('new', now + 5000), 0)
    noteFailure('new', now + 5000)
    assert.ok(lockedFor('new', now + 5000) > 0)
  } finally {
    for (const name of names) clearFailures(name)
  }
})

test('a Forwarded header names a host that must be allowed too', async () => {
  await withAuth({}, async () => {
    const ask = (forwarded: string) =>
      middleware(requestFor('http://nas.local/api/status', { forwarded }))
    assert.equal((await ask('for=1.2.3.4;host=evil.example;proto=https')).status, 421)
    assert.equal((await ask('host="Evil.Example"')).status, 421)
    assert.equal((await ask('for=1.2.3.4, host=evil.example')).status, 421)
    assert.equal((await ask('for=1.2.3.4;host=nas.local')).status, 200)
  })
})

// --------------------------------------------------------------------------
// The sign-in form's route (lib/sign-in.ts), with the proxy's own counters.
// --------------------------------------------------------------------------
const checks = { clientOf, attempt, timingSafeEqual }
const form = (token: unknown, headers: Record<string, string> = {}, next = '/settings') =>
  checkSignIn(
    new Request('http://nas.local/sign-in/submit', {
      method: 'POST',
      headers: { host: 'nas.local', 'content-type': 'application/json', ...headers },
      body: JSON.stringify({ token, next }),
    }),
    checks,
  )

test('the sign-in form accepts the token, and only a path on this site as the target', async () => {
  await withAuth({ WEBUI_AUTH_TOKEN: 'secret' }, async () => {
    assert.deepEqual(await form('secret'), { status: 200, body: { target: '/settings' } })
    assert.equal((await form('secret', {}, '//evil.example')).body.target, '/')
    assert.equal((await form('nope')).status, 401)
    assert.equal((await form(42)).status, 401)
  })
  // With no token configured nothing can match, an empty one included.
  await withAuth({}, async () => assert.equal((await form('')).status, 401))
})

test('the sign-in form is refused from another site', async () => {
  await withAuth({ WEBUI_AUTH_TOKEN: 'secret' }, async () => {
    const from = async (headers: Record<string, string>) => (await form('secret', headers)).status
    assert.equal(await from({ 'sec-fetch-site': 'cross-site' }), 403)
    assert.equal(await from({ 'sec-fetch-site': 'same-site' }), 403)
    assert.equal(await from({ origin: 'http://evil.example' }), 403)
    assert.equal(await from({ origin: 'null' }), 403)
    assert.equal(await from({ 'sec-fetch-site': 'same-origin' }), 200)
    assert.equal(await from({ origin: 'http://nas.local' }), 200)
    // Behind a proxy that replaced Host: the forwarded name, or the configured address.
    const proxied = { host: 'webui:3000', origin: 'https://music.example.com' }
    assert.equal(await from(proxied), 403)
    assert.equal(await from({ ...proxied, 'x-forwarded-host': 'music.example.com' }), 200)
    process.env.WEBUI_BASE_URL = 'https://music.example.com'
    try {
      assert.equal(await from(proxied), 200)
    } finally {
      delete process.env.WEBUI_BASE_URL
    }
  })
})

test('the sign-in form shares the wait with the proxy, and an oversized body is refused', async () => {
  await withAuth({ WEBUI_AUTH_TOKEN: 'secret' }, async () => {
    const wrong = await Promise.all(Array.from({ length: 30 }, () => form('nope')))
    assert.equal(wrong.filter((answer) => answer.status === 401).length, 10)
    const held = await form('secret')
    assert.equal(held.status, 429)
    assert.ok(Number(held.headers?.['Retry-After']) > 0)
    // The same wait holds a Bearer request.
    const bearer = requestFor('http://x/api/bridge', { authorization: 'Bearer secret' })
    assert.equal((await middleware(bearer)).status, 429)
    clearFailures('direct')
    assert.equal((await form('x'.repeat(20_000))).status, 413)
  })
})

test('attempts are counted per client only behind a proxy the owner declared', () => {
  const saved = process.env.WEBUI_TRUST_PROXY
  try {
    delete process.env.WEBUI_TRUST_PROXY
    assert.equal(clientOf('203.0.113.9'), 'direct')
    process.env.WEBUI_TRUST_PROXY = '1'
    // The last entry is the one the proxy added; earlier ones are the sender's.
    assert.equal(clientOf('1.2.3.4, 203.0.113.9'), '203.0.113.9')
    assert.equal(clientOf(null), 'direct')
  } finally {
    if (saved === undefined) delete process.env.WEBUI_TRUST_PROXY
    else process.env.WEBUI_TRUST_PROXY = saved
  }
})
test('a host name is checked as a browser would send it, and so is a forwarded one', async () => {
  for (const host of ['evil.example#.local', 'a,b.local', '[evil', 'evil.example.'])
    assert.equal(hostAllowed(host), false, host)
  for (const host of ['nas.local.', '[fe80::1]:3000', 'NAS.Local:8080'])
    assert.equal(hostAllowed(host), true, host)
  await withAuth({}, async () => {
    // A catch-all proxy passed the page's own name along and replaced Host.
    const rebound = requestFor('http://x/api/bridge', {
      host: 'webui:3000',
      'x-forwarded-host': 'evil.example',
    })
    assert.equal((await middleware(rebound)).status, 421)
    const local = requestFor('http://x/api/bridge', {
      host: 'webui:3000',
      'x-forwarded-host': 'nas.local',
    })
    assert.equal((await middleware(local)).status, 200)
  })
})
