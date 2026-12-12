'use server'

import { cookies } from 'next/headers'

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
  // Only same-origin paths, so a crafted link cannot bounce someone offsite.
  const target = next.startsWith('/') && !next.startsWith('//') ? next : '/'

  // The same constant-time comparison the request check uses.
  if (!token || !(await timingSafeEqual(supplied, token)))
    return { error: 'That token does not match. Check it and try again.' }

  const jar = await cookies()
  jar.set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: 60 * 60 * 24 * 30,
  })
  return { target }
}
