import { NextRequest, NextResponse } from 'next/server'
import {
  finishOAuth,
  OAUTH_COOKIE,
  OAUTH_COOKIE_PATH,
  oauthConfig,
  SESSION_EXPIRED,
} from '@/lib/bridge/oauth'
import { secureCookie } from '@/lib/redirect'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export async function GET(request: NextRequest) {
  let base: string
  try {
    base = new URL(oauthConfig().redirectUri).origin
  } catch {
    // There is no known address to send the browser back to, so this is a
    // plain page of text.
    return new NextResponse(
      'YouTube Music sign-in is not set up on this server. Set GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and WEBUI_BASE_URL in .env, restart the web UI container, then connect again from the Playlist sync page.',
      { status: 400, headers: { 'Content-Type': 'text/plain; charset=utf-8' } },
    )
  }
  const destination = new URL('/sync', base)
  try {
    if (request.nextUrl.searchParams.has('error')) throw new Error('cancelled')
    const code = request.nextUrl.searchParams.get('code') || ''
    const state = request.nextUrl.searchParams.get('state') || ''
    if (!code) throw new Error('no-code')
    await finishOAuth(code, state, request.cookies.get(OAUTH_COOKIE)?.value || '')
    destination.searchParams.set('connected', 'youtube')
  } catch (error) {
    // A code, which the page turns into its own sentence. Sentences are not
    // passed in the address, where anyone could write one.
    const reason = error instanceof Error ? error.message : ''
    destination.searchParams.set(
      'connectionError',
      reason === 'cancelled' || reason === 'no-code'
        ? reason
        : reason === SESSION_EXPIRED
          ? 'expired'
          : 'failed',
    )
  }
  const response = NextResponse.redirect(destination)
  response.cookies.set(OAUTH_COOKIE, '', {
    path: OAUTH_COOKIE_PATH,
    maxAge: 0,
    httpOnly: true,
    sameSite: 'lax',
    secure: secureCookie(base, null),
  })
  response.headers.set('Cache-Control', 'no-store')
  return response
}
