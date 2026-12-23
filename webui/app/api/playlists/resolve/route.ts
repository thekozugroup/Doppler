import { NextResponse } from 'next/server'
import { readJson } from '@/lib/body'
import { fetchPlaylistMetadata, isPlaylistUrl } from '@/lib/apple-music'
import { writeNameCacheEntry } from '@/lib/store'
import { errorDetail } from '@/lib/utils'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function POST(request: Request) {
  let url: string
  try {
    const body = (await readJson(request, 10_000)) as { url?: unknown }
    url = typeof body?.url === 'string' ? body.url.trim() : ''
  } catch (error) {
    return NextResponse.json(
      {
        error: 'The web UI could not read that request. Reload the page, then try again.',
        detail: errorDetail(error),
      },
      { status: 400 },
    )
  }
  if (!isPlaylistUrl(url)) {
    return NextResponse.json(
      {
        error:
          'That is not an Apple Music playlist link. Copy the link from the playlist’s Share menu in Apple Music.',
        detail: `Received: ${url || '(nothing)'}`,
      },
      { status: 400 },
    )
  }

  const meta = await fetchPlaylistMetadata(url, 5000)
  if (!meta.name && meta.songCount === undefined) {
    return NextResponse.json(
      {
        error:
          'Apple Music did not return the playlist’s name within 5 seconds. The playlist may be private, or the link out of date.',
      },
      { status: 502 },
    )
  }

  try {
    await writeNameCacheEntry(url, meta)
  } catch (error) {
    return NextResponse.json(
      {
        error:
          'The playlist name was found but could not be saved. Check that the config folder is writable, then try again.',
        detail: errorDetail(error),
      },
      { status: 500 },
    )
  }
  return NextResponse.json({ url, name: meta.name || null, songCount: meta.songCount ?? null })
}
