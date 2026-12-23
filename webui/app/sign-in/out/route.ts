import { NextResponse } from 'next/server'

import { SESSION_COOKIE } from '@/proxy'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/*
 * Ends the browser's session by dropping its cookie. Nothing is checked: the
 * worst another site could do through this is sign the owner out, and a
 * cross-site POST does not carry the cookie's SameSite=Lax anyway.
 */
export function POST() {
  const response = NextResponse.json({ ok: true })
  response.cookies.set(SESSION_COOKIE, '', { path: '/', maxAge: 0, httpOnly: true })
  return response
}
