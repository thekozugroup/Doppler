import { BodyTooLarge, readJson } from './body.ts'
import { safeNext } from './redirect.ts'

/** What the check needs from the request proxy. Passed in, so this file can be tested alone. */
export interface SignInChecks {
  clientOf(forwarded: string | null): string
  lockedFor(client: string): number
  noteFailure(client: string): void
  forgive(client: string): void
  timingSafeEqual(a: string, b: string): Promise<boolean>
}

export interface SignInAnswer {
  status: number
  body: { target?: string; error?: string }
  headers?: Record<string, string>
}

/**
 * This path is outside the proxy's matcher (the form must be reachable while
 * signed out), so the cross-site check is made here.
 */
export function sameSite(request: Request): boolean {
  const site = request.headers.get('sec-fetch-site')
  if (site) return site === 'same-origin'
  const origin = request.headers.get('origin')
  if (!origin) return true // not a browser
  try {
    const from = new URL(origin)
    if (from.host === request.headers.get('host')) return true
    // A reverse proxy that replaces Host says which name the browser used.
    const forwarded = (request.headers.get('x-forwarded-host') || '').split(',')[0].trim()
    if (forwarded && from.host === forwarded) return true
    return (
      Boolean(process.env.WEBUI_BASE_URL) &&
      from.origin === new URL(process.env.WEBUI_BASE_URL!).origin
    )
  } catch {
    return false
  }
}

/** Checks the token the sign-in form sent. A 200 answer means the session cookie is to be set. */
export async function checkSignIn(request: Request, checks: SignInChecks): Promise<SignInAnswer> {
  if (!sameSite(request))
    return {
      status: 403,
      body: {
        error:
          'This request came from another site, so it was refused. Open the web UI directly, then try again.',
      },
    }
  let body: { token?: unknown; next?: unknown }
  try {
    body = ((await readJson(request, 10_000)) || {}) as typeof body
  } catch (error) {
    return {
      status: error instanceof BodyTooLarge ? 413 : 400,
      body: { error: 'The web UI could not read that request. Reload the page, then try again.' },
    }
  }
  const supplied = typeof body.token === 'string' ? body.token : ''
  const token = process.env.WEBUI_AUTH_TOKEN || ''

  // After a run of wrong tokens, none is looked at until the wait is over.
  const client = checks.clientOf(request.headers.get('x-forwarded-for'))
  const wait = checks.lockedFor(client)
  if (wait)
    return {
      status: 429,
      body: { error: `Too many failed sign-in attempts. Try again in ${wait} seconds.` },
      headers: { 'Retry-After': String(wait) },
    }
  // Counted before it is checked, so that many sent at once cannot all be checked.
  checks.noteFailure(client)
  if (!token || !(await checks.timingSafeEqual(supplied, token)))
    return { status: 401, body: { error: 'That token does not match. Check it and try again.' } }
  checks.forgive(client)
  return {
    status: 200,
    body: { target: safeNext(typeof body.next === 'string' ? body.next : '/') },
  }
}
