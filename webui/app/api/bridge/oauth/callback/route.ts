import { NextRequest, NextResponse } from 'next/server'
import {
  finishOAuth,
  OAUTH_COOKIE,
  OAUTH_COOKIE_PATH,
  oauthConfig,
} from '@/lib/bridge/oauth'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export async function GET(request: NextRequest) {
  let base: string
  try {
    base = new URL(oauthConfig().redirectUri).origin
  } catch {
    return NextResponse.json(
      { error: 'YouTube sign-in is not configured.' },
      { status: 400 },
    )
  }
  const destination = new URL('/sync', base)
  try {
    if (request.nextUrl.searchParams.has('error'))
      throw new Error('Sign-in was cancelled. Your playlists were not changed.')
    const code = request.nextUrl.searchParams.get('code') || ''
    const state = request.nextUrl.searchParams.get('state') || ''
    if (!code)
      throw new Error(
        'Google did not return an authorization code. Try connecting again.',
      )
    await finishOAuth(
      code,
      state,
      request.cookies.get(OAUTH_COOKIE)?.value || '',
    )
    destination.searchParams.set('connected', 'youtube')
  } catch (error) {
    destination.searchParams.set(
      'connectionError',
      error instanceof Error ? error.message : 'Sign-in failed.',
    )
  }
  const response = NextResponse.redirect(destination)
  response.cookies.set(OAUTH_COOKIE, '', {
    path: OAUTH_COOKIE_PATH,
    maxAge: 0,
    httpOnly: true,
    sameSite: 'lax',
    secure: new URL(base).protocol === 'https:',
  })
  response.headers.set('Cache-Control', 'no-store')
  return response
}
