'use server'

import { cookies, headers } from 'next/headers'

import { safeNext, secureCookie } from '@/lib/redirect'
import { SESSION_COOKIE, timingSafeEqual } from '@/proxy'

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

  // The same constant-time comparison the request check uses.
  if (!token || !(await timingSafeEqual(supplied, token)))
    return { error: 'That token does not match. Check it and try again.' }

  const jar = await cookies()
  const proto = (await headers()).get('x-forwarded-proto')
  jar.set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: secureCookie(process.env.WEBUI_BASE_URL, proto),
    path: '/',
    maxAge: 60 * 60 * 24 * 30,
  })
  return { target }
}
