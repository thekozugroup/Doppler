// The browser uses a session cookie. External clients use headers. Never put
// secrets into URLs, which can appear in logs and browser history.
import { NextResponse } from 'next/server'
import type { NextRequest } from 'next/server'

// Comparisons go through a SHA-256 digest first: equal-length buffers compared
// byte-by-byte in full, so neither length nor prefix leaks through timing.
export async function timingSafeEqual(a: string, b: string): Promise<boolean> {
  const encoder = new TextEncoder()
  const [da, db] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(a)),
    crypto.subtle.digest('SHA-256', encoder.encode(b)),
  ])
  const va = new Uint8Array(da)
  const vb = new Uint8Array(db)
  let diff = 0
  for (let i = 0; i < va.length; i++) diff |= va[i] ^ vb[i]
  return diff === 0
}

export const SESSION_COOKIE = 'gamdl_session'

const UNSAFE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])
/**
 * Listing a service's playlists changes nothing, but it takes the lock and
 * spends the YouTube allowance, so it is refused like a change.
 */
const asksService = (url: URL) =>
  url.pathname === '/api/bridge' && url.searchParams.has('playlists')

/** The host of an origin or a Host header, lower-cased and without its port. */
function hostName(value: string): string {
  const host = value.trim().toLowerCase()
  if (host.startsWith('[')) return host.slice(0, host.indexOf(']') + 1)
  return host.replace(/:\d+$/, '')
}
const baseUrl = (): URL | null => {
  try {
    return process.env.WEBUI_BASE_URL ? new URL(process.env.WEBUI_BASE_URL) : null
  } catch {
    return null
  }
}

/**
 * Whether `host` is a name this web UI may be reached by.
 *
 * With no sign-in set, the only thing between a web page and this API is the
 * browser's same-origin rule. A page can get around that by pointing its own
 * domain at this machine's address ("DNS rebinding"); its requests then
 * arrive as same-origin, but under the page's domain. So a request is only
 * served under a name a private install is reached by: an address, a
 * local name, or a name the owner listed.
 */
export function hostAllowed(host: string | null): boolean {
  const listed = (process.env.WEBUI_ALLOWED_HOSTS || '')
    .split(',')
    .map((item) => hostName(item))
    .filter(Boolean)
  if (listed.includes('*')) return true
  if (!host) return false
  const name = hostName(host)
  // A browser only sends letters, digits, dots and hyphens, or a bracketed
  // IPv6 address. Anything else did not come from an address bar.
  if (!/^[a-z0-9.-]+$/.test(name) && !/^\[[0-9a-f:.]+\]$/.test(name)) return false
  if (listed.includes(name)) return true
  if (baseUrl() && hostName(baseUrl()!.host) === name) return true
  // An address is not a name a page can make point elsewhere.
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(name) || name.startsWith('[')) return true
  // A fully qualified local name ("nas.local.") is the same name.
  if (name.endsWith('.')) return hostAllowed(name.slice(0, -1))
  // Single-label names (localhost, nas, a compose service) and the suffixes
  // reserved for private networks cannot be registered by an outsider.
  if (!name.includes('.')) return /^[a-z0-9-]+$/.test(name)
  return /\.(local|lan|home|internal|localhost|home\.arpa|ts\.net)$/.test(name)
}

/** Host, and the names a reverse proxy says the browser used, must all pass. */
export function hostsAllowed(headers: Headers): boolean {
  const forwarded = (headers.get('x-forwarded-host') || '').split(',')
  for (const match of (headers.get('forwarded') || '').matchAll(/host="?([^;,"\s]+)/gi))
    forwarded.push(match[1])
  return (
    hostAllowed(headers.get('host')) &&
    forwarded.every((name) => !name.trim() || hostAllowed(name.trim()))
  )
}

// --- Sessions ----------------------------------------------------------------
// The cookie a browser carries is not the token or the password. It is a
// signature over them, made with a key only this installation has, so it
// cannot be worked out from a guess and it stops working when they change.
async function sessionKey(): Promise<string> {
  return (shared.__gamdlSessionKey ??= (async () => {
    const fresh = Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) =>
      byte.toString(16).padStart(2, '0'),
    ).join('')
    try {
      // Kept beside the settings, so a restart does not sign everyone out.
      const fs = await import('node:fs/promises')
      const file = `${process.env.CONFIG_DIR || '/config'}/.session-key`
      const saved = (await fs.readFile(file, 'utf-8').catch(() => '')).trim()
      if (!/^[0-9a-f]{64}$/.test(saved)) await fs.writeFile(file, fresh, { mode: 0o600 })
      // Also for a file that was already there with a looser mode.
      await fs.chmod(file, 0o600)
      if (/^[0-9a-f]{64}$/.test(saved)) return saved
    } catch (error) {
      console.warn(
        `The session key could not be kept in the config folder, so browsers sign in again after a restart: ${error instanceof Error ? error.message : error}`,
      )
      // Nowhere to keep it: sessions then last until the next restart.
    }
    return fresh
  })())
}
/** The cookie value for the credentials configured now, or '' when there are none. */
export async function sessionValue(): Promise<string> {
  const token = process.env.WEBUI_AUTH_TOKEN || ''
  const username = process.env.WEBUI_USERNAME || ''
  const password = process.env.WEBUI_PASSWORD || ''
  if (!token && !(username && password)) return ''
  const encoder = new TextEncoder()
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(await sessionKey()),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const signed = await crypto.subtle.sign(
    'HMAC',
    key,
    encoder.encode(JSON.stringify([token, username, password])),
  )
  return Array.from(new Uint8Array(signed), (byte) => byte.toString(16).padStart(2, '0')).join('')
}
export const sessionCookie = (forwardedProto: string | null) => ({
  httpOnly: true,
  sameSite: 'lax' as const,
  secure:
    (baseUrl()?.protocol || `${(forwardedProto || '').split(',')[0].trim().toLowerCase()}:`) ===
    'https:',
  path: '/',
  maxAge: 60 * 60 * 24 * 30,
})

// --- Sign-in attempts --------------------------------------------------------
// A wrong token or password is cheap to send, so after a run of them the
// sender waits. Kept in memory: a restart forgets it, which is fine.
const MAX_FAILURES = 10
const LOCK_MS = 60_000
/** A count is forgotten this long after the last wrong attempt. */
const FORGET_MS = 10 * LOCK_MS
/** The most senders whose counts are kept. */
const MAX_CLIENTS = 5000
// The proxy and the sign-in route are bundled apart, so the count lives on the
// process, not in this module.
const shared = globalThis as unknown as {
  /** `until`: the end of the wait. `last`: when the last wrong attempt was made. */
  __gamdlFailures?: Map<string, { count: number; until: number; last: number }>
  __gamdlSessionKey?: Promise<string>
  __gamdlQueues?: Map<string, Promise<unknown>>
}
const failures = (shared.__gamdlFailures ??= new Map())
/**
 * Whose attempts are counted together. X-Forwarded-For is whatever the sender
 * wrote unless a reverse proxy put it there, so it is only read when the owner
 * says there is one (WEBUI_TRUST_PROXY=1), and then the last entry, which is
 * the one that proxy added. Otherwise every sender shares one count.
 */
export const clientOf = (forwarded: string | null): string => {
  if (!/^(1|true|yes)$/i.test(process.env.WEBUI_TRUST_PROXY || '')) return 'direct'
  return (forwarded || '').split(',').pop()!.trim() || 'direct'
}
/** Seconds the sender still has to wait, or 0. */
export function lockedFor(client: string, now = Date.now()): number {
  const entry = failures.get(client)
  return entry && entry.until > now ? Math.ceil((entry.until - now) / 1000) : 0
}
export function noteFailure(client: string, now = Date.now()): void {
  // Bounded. Clearing would release every wait, and dropping the oldest
  // entry would let many senders with one wrong attempt each push out a
  // sender that is waiting. So the oldest entry that is not in a wait goes
  // first, and one that is in a wait goes only when all of them are.
  if (failures.size >= MAX_CLIENTS && !failures.has(client)) {
    let oldest: string | undefined
    for (const [key, entry] of failures) {
      oldest ??= key
      if (entry.until > now) continue
      oldest = key
      break
    }
    failures.delete(oldest as string)
  }
  const entry = failures.get(client)
  // The ten minutes run from the last wrong attempt, not from the end of a wait.
  const count = entry && now - entry.last < FORGET_MS ? entry.count + 1 : 1
  failures.delete(client) // re-added last, so it is the newest
  failures.set(client, { count, until: count >= MAX_FAILURES ? now + LOCK_MS : now, last: now })
}
export const clearFailures = (client: string) => void failures.delete(client)
/**
 * Checks one offered credential. The checks of one sender are made one after
 * the other, so each sees the count the ones before it left: many wrong ones
 * sent at once cannot all be checked, and a right one is never counted.
 * Answers whether it was right, and how long the sender has to wait if it was
 * not looked at.
 */
export function attempt(
  client: string,
  check: () => Promise<boolean>,
): Promise<{ ok: boolean; wait: number }> {
  const queues = (shared.__gamdlQueues ??= new Map())
  const run = async () => {
    const wait = lockedFor(client)
    if (wait) return { ok: false, wait }
    if (await check().catch(() => false)) return { ok: true, wait: 0 }
    noteFailure(client)
    return { ok: false, wait: 0 }
  }
  const turn = (queues.get(client) ?? Promise.resolve()).then(run, run)
  queues.set(client, turn)
  void turn.finally(() => {
    if (queues.get(client) === turn) queues.delete(client)
  })
  return turn
}

/**
 * Refuse state-changing requests that a third-party page initiated.
 *
 * Now that a session cookie exists, a browser attaches it automatically — so
 * without this, any page the user visits could POST to /api/playlists or
 * /api/settings on their behalf. `Sec-Fetch-Site` is the modern signal;
 * `Origin` is the fallback for anything that does not send it.
 */
function isCrossSiteWrite(request: NextRequest): boolean {
  if (!UNSAFE_METHODS.has(request.method) && !asksService(request.nextUrl)) return false

  const fetchSite = request.headers.get('sec-fetch-site')
  if (fetchSite) return fetchSite !== 'same-origin' && fetchSite !== 'none'

  const origin = request.headers.get('origin')
  // curl and other non-browser clients send neither. For a plain read over
  // http to a LAN address a browser sends neither too, so the page adds a
  // header that another site's page cannot.
  if (!origin)
    return (
      asksService(request.nextUrl) &&
      !request.headers.has('x-requested-with') &&
      // Not Basic: a browser adds a saved password to any site's request by itself.
      !/^bearer /i.test(request.headers.get('authorization') || '')
    )
  try {
    const from = new URL(origin)
    if (from.host === request.headers.get('host')) return false
    // Behind a reverse proxy that rewrites Host, the page's origin is the
    // address the owner configured, not the one the proxy forwards to.
    return from.origin !== baseUrl()?.origin
  } catch {
    return true
  }
}

async function tokenAllows(request: NextRequest, token: string): Promise<boolean> {
  const header = request.headers.get('authorization') || ''
  return (
    header.toLowerCase().startsWith('bearer ') && timingSafeEqual(header.slice(7).trim(), token)
  )
}

/** Tell Settings how to connect without returning any of the keys. */
export function mcpAccess() {
  const key = process.env.MCP_AUTH_TOKEN
  const owner = process.env.WEBUI_AUTH_TOKEN
  const password = process.env.WEBUI_USERNAME && process.env.WEBUI_PASSWORD
  if (key) {
    if ((!owner && !password) || key === owner || key === password) return 'invalid'
    return 'agent'
  }
  return owner ? 'shared' : password ? 'basic' : 'open'
}

function wantsHtml(request: NextRequest): boolean {
  if (request.nextUrl.pathname.startsWith('/api/')) return false
  return (request.headers.get('accept') || '').includes('text/html')
}

async function basicAllows(
  request: NextRequest,
  username: string,
  password: string,
): Promise<boolean> {
  const header = request.headers.get('authorization') || ''
  if (!header.toLowerCase().startsWith('basic ')) return false
  let decoded: string
  try {
    // atob returns one character per byte, i.e. Latin-1. Browsers encode Basic
    // credentials as UTF-8 and our own 401 advertises charset="UTF-8", so the
    // bytes have to be re-read as UTF-8 — otherwise an accent or an emoji in
    // WEBUI_USERNAME/WEBUI_PASSWORD can never authenticate.
    const bytes = Uint8Array.from(atob(header.slice(6).trim()), (c) => c.charCodeAt(0))
    decoded = new TextDecoder().decode(bytes)
  } catch {
    return false
  }
  const separator = decoded.indexOf(':')
  if (separator < 0) return false
  const [user, pass] = [decoded.slice(0, separator), decoded.slice(separator + 1)]
  // Evaluate both so a wrong username costs the same time as a wrong password.
  const [userOk, passOk] = await Promise.all([
    timingSafeEqual(user, username),
    timingSafeEqual(pass, password),
  ])
  return userOk && passOk
}

export async function proxy(request: NextRequest) {
  if (isCrossSiteWrite(request)) {
    return NextResponse.json(
      {
        error:
          'This request came from another site, so it was refused. Open the web UI directly, then try again.',
        detail:
          'Requests that change something, or ask a music service, must come from the web UI’s own address.',
      },
      { status: 403 },
    )
  }

  // A separate MCP key cannot reach the UI, the write-permission switch
  // or another API. It never creates a browser session.
  const agentRoute = request.nextUrl.pathname === '/api/mcp' && Boolean(process.env.MCP_AUTH_TOKEN)
  if (agentRoute && mcpAccess() !== 'agent')
    return NextResponse.json(
      { error: 'Set a web UI login and a separate MCP_AUTH_TOKEN before using MCP.' },
      { status: 503 },
    )
  const token = (agentRoute ? process.env.MCP_AUTH_TOKEN : process.env.WEBUI_AUTH_TOKEN) || ''
  const username = process.env.WEBUI_USERNAME || ''
  const password = process.env.WEBUI_PASSWORD || ''
  const basicConfigured = !agentRoute && Boolean(username && password)

  if (!token && !basicConfigured) {
    // Nobody signs in, so the name the request came under is all there is to
    // check. A reverse proxy may have replaced Host with its upstream's name;
    // the name the browser used is then in X-Forwarded-Host, and must pass too.
    if (hostsAllowed(request.headers)) return NextResponse.next()
    return NextResponse.json(
      {
        error:
          'This address is not one the web UI answers to. Add its host name to WEBUI_ALLOWED_HOSTS, or set WEBUI_BASE_URL to it, then restart the web UI.',
        detail:
          'Without a sign-in, requests are served only under an IP address, a local name, or a listed host name. This stops other websites from reaching the web UI through your browser.',
      },
      { status: 421 },
    )
  }

  // A browser cannot attach an Authorization header to a document request, and
  // EventSource cannot attach one at all, so a signed-in browser carries a
  // cookie. It is checked first and is never made to wait: it cannot be
  // guessed, and the owner must not be kept out while someone else guesses.
  const cookie = request.cookies.get(SESSION_COOKIE)?.value
  if (!agentRoute && cookie && (await timingSafeEqual(cookie, await sessionValue())))
    return NextResponse.next()

  // A token or password that was offered. After a run of wrong ones, none is
  // even looked at until the wait is over; otherwise a guesser would just
  // ignore the refusals and watch for the one that works.
  if (request.headers.get('authorization')) {
    const client = clientOf(request.headers.get('x-forwarded-for'))
    let byPassword = false
    const { ok, wait } = await attempt(client, async () => {
      if (token && (await tokenAllows(request, token))) return true
      byPassword = basicConfigured && (await basicAllows(request, username, password))
      return byPassword
    })
    if (wait)
      return NextResponse.json(
        { error: `Too many failed sign-in attempts. Try again in ${wait} seconds.` },
        { status: 429, headers: { 'Retry-After': String(wait) } },
      )
    if (ok) {
      const response = NextResponse.next()
      // A browser using the password prompt gets the cookie too, so it is not
      // made to wait later because of someone else's wrong guesses.
      if (byPassword)
        response.cookies.set(
          SESSION_COOKIE,
          await sessionValue(),
          sessionCookie(request.headers.get('x-forwarded-proto')),
        )
      return response
    }
  }

  // A browser asking for a page gets somewhere it can actually sign in. An API
  // client gets a machine-readable refusal.
  if (wantsHtml(request) && token && request.nextUrl.pathname !== '/sign-in') {
    const signIn = request.nextUrl.clone()
    signIn.pathname = '/sign-in'
    signIn.search = ''
    const destination = request.nextUrl.clone()
    for (const name of ['token', 'password', 'access_token', 'api_key'])
      destination.searchParams.delete(name)
    signIn.searchParams.set('next', destination.pathname + destination.search)
    const response = NextResponse.redirect(signIn)
    // A cookie from before the token changed is of no use; drop it.
    if (cookie) response.cookies.set(SESSION_COOKIE, '', { path: '/', maxAge: 0 })
    return response
  }

  const headers: Record<string, string> = {}
  if (basicConfigured) headers['WWW-Authenticate'] = 'Basic realm="Doppler", charset="UTF-8"'
  return NextResponse.json(
    {
      error: agentRoute
        ? 'Send the MCP token in the Authorization header as a Bearer token.'
        : 'Sign-in required. Send the access token or the username and password set for the web UI.',
    },
    { status: 401, headers },
  )
}

export const config = {
  // Everything except Next's own static assets; API routes included.
  //
  // api/health is deliberately public: compose's healthcheck fetches it from
  // inside the container with no credentials, so gating it would mark the
  // container unhealthy forever as soon as an operator sets WEBUI_AUTH_TOKEN.
  // It exposes nothing but heartbeat state and a version string.
  //
  // Each exclusion ends at the end of the path or at a slash, so that only the
  // path itself and what is under it are left out: /sign-in and /sign-in/out,
  // but not /sign-in-x. The sign-in page is also left out under the two forms
  // Next itself may ask for a page's data in (.rsc and .segments/), as it was
  // before.
  matcher: [
    '/((?!_next/static(?:/|$)|_next/image(?:/|$)|favicon\\.ico$|icon\\.svg$|api/health(?:/|$)|sign-in(?:/|\\.rsc$|\\.segments/|$)).*)',
  ],
}
