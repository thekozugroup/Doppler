import { NextResponse } from 'next/server'
import { configMessage } from '@/lib/fsx'
import { readJson } from '@/lib/body'
import { canonicalKey, fetchPlaylistMetadata, isPlaylistUrl, normalizeUrl } from '@/lib/apple-music'
import { readPlaylistUrls, writeNameCacheEntry } from '@/lib/store'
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
    const key = canonicalKey(url)
    const original = (await readPlaylistUrls()).find((item) => canonicalKey(item) === key)
    await writeNameCacheEntry(original ?? normalizeUrl(url), meta)
  } catch (error) {
    return NextResponse.json(
      {
        error: configMessage(
          error,
          'The playlist name was found but could not be saved. Check that the config folder is writable, then try again.',
        ),
        detail: errorDetail(error),
      },
      { status: 500 },
    )
  }
  return NextResponse.json({
    url: normalizeUrl(url),
    name: meta.name || null,
    songCount: meta.songCount ?? null,
  })
}
