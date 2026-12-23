// Optional authentication. With no auth env vars set the UI stays open, which
// is today's behavior for LAN-only deployments. Setting WEBUI_AUTH_TOKEN
// and/or WEBUI_USERNAME+WEBUI_PASSWORD gates every route; either credential
// type is accepted when both are configured. On the log stream only, the token
// also works as ?token=, because EventSource cannot send headers.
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

/** The only route allowed to authenticate with ?token= — EventSource cannot
 *  set headers, and it is the one client that needs the escape hatch. */
const STREAM_PATH = '/api/logs/stream'

const UNSAFE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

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

// --- Sign-in attempts --------------------------------------------------------
// A wrong token or password is cheap to send, so after a run of them the
// sender waits. Kept in memory: a restart forgets it, which is fine.
const MAX_FAILURES = 10
const LOCK_MS = 60_000
const failures = new Map<string, { count: number; until: number }>()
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
  if (failures.size > 5000) failures.clear()
  const entry = failures.get(client)
  const count = entry && now - entry.until < 10 * LOCK_MS ? entry.count + 1 : 1
  failures.set(client, { count, until: count >= MAX_FAILURES ? now + LOCK_MS : now })
}
export const clearFailures = (client: string) => void failures.delete(client)

/**
 * Refuse state-changing requests that a third-party page initiated.
 *
 * Now that a session cookie exists, a browser attaches it automatically — so
 * without this, any page the user visits could POST to /api/playlists or
 * /api/settings on their behalf. `Sec-Fetch-Site` is the modern signal;
 * `Origin` is the fallback for anything that does not send it.
 */
function isCrossSiteWrite(request: NextRequest): boolean {
  if (!UNSAFE_METHODS.has(request.method)) return false

  const fetchSite = request.headers.get('sec-fetch-site')
  if (fetchSite) return fetchSite !== 'same-origin' && fetchSite !== 'none'

  const origin = request.headers.get('origin')
  if (!origin) return false // curl and other non-browser clients send neither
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
  if (header.toLowerCase().startsWith('bearer ')) {
    if (await timingSafeEqual(header.slice(7).trim(), token)) return true
  }
  // A query token is only honoured on the SSE endpoint, which is the one
  // consumer that genuinely cannot send a header. Query strings end up in
  // proxy logs, browser history and Referer headers, so accepting one
  // everywhere would be handing the secret out for convenience.
  if (request.nextUrl.pathname === STREAM_PATH) {
    const query = request.nextUrl.searchParams.get('token')
    if (query !== null && (await timingSafeEqual(query, token))) return true
  }
  // A browser cannot attach an Authorization header to a document request, and
  // EventSource cannot attach one at all — so without a cookie, token auth
  // locked people out of their own UI with a JSON 401 and no way to sign in.
  const cookie = request.cookies.get(SESSION_COOKIE)?.value
  if (cookie && (await timingSafeEqual(cookie, token))) return true
  return false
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
        detail: 'Requests that change something must come from the web UI’s own address.',
      },
      { status: 403 },
    )
  }

  const token = process.env.WEBUI_AUTH_TOKEN || ''
  const username = process.env.WEBUI_USERNAME || ''
  const password = process.env.WEBUI_PASSWORD || ''
  const basicConfigured = Boolean(username && password)

  if (!token && !basicConfigured) {
    // Nobody signs in, so the name the request came under is all there is to
    // check. A reverse proxy may have replaced Host with its upstream's name;
    // the name the browser used is then in X-Forwarded-Host, and must pass too.
    const forwarded = request.headers.get('x-forwarded-host')
    if (
      hostAllowed(request.headers.get('host')) &&
      (!forwarded || forwarded.split(',').every((name) => hostAllowed(name)))
    )
      return NextResponse.next()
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

  // A correct credential always passes: the wait below slows guessing, and
  // must never keep the owner out while someone else is guessing.
  if (token && (await tokenAllows(request, token))) return NextResponse.next()

  if (basicConfigured && (await basicAllows(request, username, password)))
    return NextResponse.next()

  // Only a request that offered a credential counts as a failed attempt; a
  // first visit without one is just someone arriving.
  if (
    request.headers.get('authorization') ||
    request.cookies.get(SESSION_COOKIE) ||
    request.nextUrl.searchParams.has('token')
  ) {
    const client = clientOf(request.headers.get('x-forwarded-for'))
    const wait = lockedFor(client)
    if (wait)
      return NextResponse.json(
        { error: `Too many failed sign-in attempts. Try again in ${wait} seconds.` },
        { status: 429, headers: { 'Retry-After': String(wait) } },
      )
    noteFailure(client)
  }

  // A browser asking for a page gets somewhere it can actually sign in. An API
  // client gets a machine-readable refusal.
  if (wantsHtml(request) && token && request.nextUrl.pathname !== '/sign-in') {
    const signIn = request.nextUrl.clone()
    signIn.pathname = '/sign-in'
    signIn.search = ''
    signIn.searchParams.set('next', request.nextUrl.pathname + request.nextUrl.search)
    return NextResponse.redirect(signIn)
  }

  const headers: Record<string, string> = {}
  if (basicConfigured) headers['WWW-Authenticate'] = 'Basic realm="gamdl", charset="UTF-8"'
  return NextResponse.json(
    {
      error:
        'Sign-in required. Send the access token or the username and password set for the web UI.',
      detail: 'Accepted: a Bearer token or Basic auth. The log stream also accepts ?token=.',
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
  matcher: ['/((?!_next/static|_next/image|favicon.ico|icon.svg|api/health|sign-in).*)'],
}
