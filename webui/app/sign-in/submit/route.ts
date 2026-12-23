import { NextResponse } from 'next/server'

import { BodyTooLarge, readJson } from '@/lib/body'
import { safeNext } from '@/lib/redirect'
import {
  clientOf,
  lockedFor,
  noteFailure,
  SESSION_COOKIE,
  sessionCookie,
  sessionValue,
  timingSafeEqual,
} from '@/proxy'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/*
 * Checks the access token and, if it matches, stores it in an httpOnly cookie
 * that every later request carries. A plain route, not a server action: an
 * action is refused by the framework when a reverse proxy has replaced Host,
 * and its list of accepted origins is fixed when the image is built.
 *
 * This path is outside the proxy's matcher (the form must be reachable while
 * signed out), so the cross-site check is made here.
 */
function sameSite(request: Request): boolean {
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

export async function POST(request: Request) {
  if (!sameSite(request))
    return NextResponse.json(
      {
        error:
          'This request came from another site, so it was refused. Open the web UI directly, then try again.',
      },
      { status: 403 },
    )
  let body: { token?: unknown; next?: unknown }
  try {
    body = ((await readJson(request, 10_000)) || {}) as typeof body
  } catch (error) {
    return NextResponse.json(
      { error: 'The web UI could not read that request. Reload the page, then try again.' },
      { status: error instanceof BodyTooLarge ? 413 : 400 },
    )
  }
  const supplied = typeof body.token === 'string' ? body.token : ''
  const token = process.env.WEBUI_AUTH_TOKEN || ''

  // After a run of wrong tokens, none is looked at until the wait is over.
  const client = clientOf(request.headers.get('x-forwarded-for'))
  const wait = lockedFor(client)
  if (wait)
    return NextResponse.json(
      { error: `Too many failed sign-in attempts. Try again in ${wait} seconds.` },
      { status: 429, headers: { 'Retry-After': String(wait) } },
    )
  if (!token || !(await timingSafeEqual(supplied, token))) {
    noteFailure(client)
    return NextResponse.json(
      { error: 'That token does not match. Check it and try again.' },
      { status: 401 },
    )
  }

  const response = NextResponse.json({
    target: safeNext(typeof body.next === 'string' ? body.next : '/'),
  })
  response.cookies.set(
    SESSION_COOKIE,
    await sessionValue(),
    sessionCookie(request.headers.get('x-forwarded-proto')),
  )
  return response
}
