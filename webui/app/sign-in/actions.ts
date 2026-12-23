'use server'

import { cookies, headers } from 'next/headers'

import { safeNext, secureCookie } from '@/lib/redirect'
import { clearFailures, lockedFor, noteFailure, SESSION_COOKIE, timingSafeEqual } from '@/proxy'

/** What the form shows after an attempt: where to go, or why not. */
export interface SignInResult {
  target?: string
  error?: string
}

/**
 * Checks the access token and, if it matches, stores it in an httpOnly cookie
 * that every later request carries. The page then goes to `target` itself, so
 * the form can show a failed request instead of leaving the page unchanged.
 */
export async function signIn(supplied: string, next: string): Promise<SignInResult> {
  const token = process.env.WEBUI_AUTH_TOKEN || ''
  const target = safeNext(next)

  const sent = await headers()
  const client = (sent.get('x-forwarded-for') || '').split(',')[0].trim() || 'direct'
  const wait = lockedFor(client)
  if (wait) return { error: `Too many failed attempts. Try again in ${wait} seconds.` }
  // The same constant-time comparison the request check uses.
  if (!token || !(await timingSafeEqual(supplied, token))) {
    noteFailure(client)
    return { error: 'That token does not match. Check it and try again.' }
  }
  clearFailures(client)

  const jar = await cookies()
  const proto = sent.get('x-forwarded-proto')
  jar.set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: secureCookie(process.env.WEBUI_BASE_URL, proto),
    path: '/',
    maxAge: 60 * 60 * 24 * 30,
  })
  return { target }
}
