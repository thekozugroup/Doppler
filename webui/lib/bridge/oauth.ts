import { randomBytes, createHash, timingSafeEqual } from 'node:crypto'
import { Refusal } from './errors.ts'
import { locked, readCredentials, saveCredentials } from './storage.ts'

export const OAUTH_COOKIE = 'gamdl_youtube_oauth'
export const OAUTH_COOKIE_PATH = '/api/bridge/oauth/callback'
export function oauthConfig(): {
  clientId: string
  clientSecret: string
  redirectUri: string
} {
  const clientId = process.env.GOOGLE_CLIENT_ID
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET
  const base = process.env.WEBUI_BASE_URL
  if (!clientId || !clientSecret || !base)
    throw new Error(
      'Set GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and WEBUI_BASE_URL to enable YouTube Music sign-in. See docs/CROSS_PLATFORM_SYNC.md.',
    )
  const url = new URL(base)
  if (
    url.protocol !== 'https:' &&
    !(url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname))
  )
    throw new Error(
      'WEBUI_BASE_URL must use HTTPS, or HTTP on localhost for development. Change it in .env, then restart the web UI container.',
    )
  return {
    clientId,
    clientSecret,
    redirectUri: `${url.origin}${OAUTH_COOKIE_PATH}`,
  }
}
export function beginOAuth(): { url: string; cookie: string } {
  const config = oauthConfig()
  const state = randomBytes(32).toString('base64url')
  const verifier = randomBytes(48).toString('base64url')
  const cookie = Buffer.from(JSON.stringify({ state, verifier, at: Date.now() })).toString(
    'base64url',
  )
  const query = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    response_type: 'code',
    scope: 'https://www.googleapis.com/auth/youtube',
    access_type: 'offline',
    prompt: 'consent',
    state,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
  })
  return {
    url: `https://accounts.google.com/o/oauth2/v2/auth?${query}`,
    cookie,
  }
}
/** Thrown by finishOAuth when the sign-in it was started with is gone or too old. The callback route matches it. */
export const SESSION_EXPIRED = 'Your sign-in session expired. Try connecting again.'

export async function finishOAuth(code: string, state: string, cookie: string): Promise<void> {
  let flow: { state?: string; verifier?: string; at?: number } | null
  try {
    flow = JSON.parse(Buffer.from(cookie, 'base64url').toString('utf8'))
  } catch {
    throw new Error(SESSION_EXPIRED)
  }
  if (
    !flow ||
    typeof flow.state !== 'string' ||
    typeof flow.verifier !== 'string' ||
    !/^[A-Za-z0-9_-]{43}$/.test(flow.state) ||
    !/^[A-Za-z0-9_-]{43}$/.test(state) ||
    !/^[A-Za-z0-9_-]{64}$/.test(flow.verifier) ||
    typeof flow.at !== 'number' ||
    !Number.isFinite(flow.at) ||
    flow.at > Date.now() + 30_000 ||
    !timingSafeEqual(Buffer.from(flow.state), Buffer.from(state)) ||
    Date.now() - flow.at > 600_000
  )
    throw new Error(SESSION_EXPIRED)
  const config = oauthConfig()
  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    signal: AbortSignal.timeout(30_000),
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: config.clientId,
      client_secret: config.clientSecret,
      redirect_uri: config.redirectUri,
      code,
      grant_type: 'authorization_code',
      code_verifier: flow.verifier,
    }),
  })
  if (!response.ok)
    throw new Error(
      'Google could not complete sign-in. Check the OAuth client settings and reconnect.',
    )
  const token = (await response.json().catch(() => {
    throw new Error('Google returned an unreadable sign-in response. Try connecting again.')
  })) as {
    access_token?: string
    refresh_token?: string
    expires_in?: number
  }
  if (
    !token ||
    typeof token.access_token !== 'string' ||
    !token.access_token ||
    typeof token.expires_in !== 'number' ||
    !Number.isFinite(token.expires_in) ||
    token.expires_in <= 0 ||
    (token.refresh_token !== undefined && typeof token.refresh_token !== 'string')
  )
    throw new Error('Google did not provide a session. Reconnect YouTube Music.')
  const save = async () => {
    const credentials = await readCredentials()
    credentials.youtube = {
      accessToken: token.access_token!,
      refreshToken: token.refresh_token,
      expiresAt: Date.now() + token.expires_in! * 1000,
    }
    await saveCredentials(credentials)
  }
  // Google's code works once, so the session is kept even while a check holds
  // the lock. A renewal that is under way there reads the credentials again
  // before it saves, and leaves a new session as it is. What holds the lock
  // for a moment only, such as Disconnect, is waited for.
  for (let left = 5; ; left--) {
    try {
      return await locked(save)
    } catch (error) {
      if (!(error instanceof Refusal)) throw error
      if (left === 0) return save()
      await new Promise((resolve) => setTimeout(resolve, 200))
    }
  }
}
