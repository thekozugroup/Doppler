import { NextResponse } from 'next/server'

import { checkSignIn } from '@/lib/sign-in'
import {
  clientOf,
  forgive,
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
 * Checks the access token and, if it matches, gives the browser a session
 * cookie that every later request carries. A plain route, not a server
 * action: an action is refused by the framework when a reverse proxy has
 * replaced Host, and its list of accepted origins is fixed when the image is
 * built.
 */
export async function POST(request: Request) {
  const answer = await checkSignIn(request, {
    clientOf,
    lockedFor,
    noteFailure,
    forgive,
    timingSafeEqual,
  })
  const response = NextResponse.json(answer.body, {
    status: answer.status,
    headers: answer.headers,
  })
  if (answer.status === 200)
    response.cookies.set(
      SESSION_COOKIE,
      await sessionValue(),
      sessionCookie(request.headers.get('x-forwarded-proto')),
    )
  return response
}
