// "Sync now" is a control file, not a container restart: the daemon watches
// /config/control every second and picks the command up without aborting
// whatever is already in flight.
import { NextResponse } from 'next/server'
import { isPlaylistUrl, normalizeUrl } from '@/lib/apple-music'
import { readBody } from '@/lib/body'
import { requestSync } from '@/lib/control'
import { errorDetail } from '@/lib/utils'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function POST(request: Request) {
  let urls: string[] = []
  try {
    const text = await readBody(request)
    if (text.trim()) {
      const body = JSON.parse(text)
      if (Array.isArray(body?.urls)) {
        if (!body.urls.every((u: unknown) => typeof u === 'string' && isPlaylistUrl(u))) {
          return NextResponse.json(
            { error: 'Choose a valid Apple Music playlist.' },
            { status: 400 },
          )
        }
        urls = body.urls.map(normalizeUrl)
      }
    }
  } catch (error) {
    return NextResponse.json(
      {
        error: 'The web UI could not read that request. Reload the page, then try again.',
        detail: errorDetail(error),
      },
      { status: 400 },
    )
  }

  try {
    await requestSync(urls)
    return NextResponse.json(
      { requested: true, scope: urls.length ? urls : 'all' },
      { status: 202 },
    )
  } catch (error) {
    return NextResponse.json(
      {
        error:
          'The check was not started because the web UI could not write to its config folder. Check that the folder is writable, then try again.',
        detail: errorDetail(error),
      },
      { status: 500 },
    )
  }
}
