import type { NextRequest } from 'next/server'
import { handleLogin } from '@/lib/download-login'
import { SESSION_COOKIE, sessionValue, timingSafeEqual } from '@/proxy'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** A configured browser login is mandatory, even on localhost. No agent or API keys. */
export async function POST(request: NextRequest) {
  return handleLogin(request, async () => {
    const cookie = request.cookies.get(SESSION_COOKIE)?.value
    if (!cookie || /^bearer /i.test(request.headers.get('authorization') || '')) return false
    const expected = await sessionValue()
    return Boolean(expected) && timingSafeEqual(cookie, expected)
  })
}
