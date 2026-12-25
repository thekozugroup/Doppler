import { NextResponse } from 'next/server'
import { configMessage } from '@/lib/fsx'
import { canonicalKey } from '@/lib/apple-music'
import { readSettings } from '@/lib/settings'
import { readPlaylistTracks, readPlaylistUrls } from '@/lib/store'
import { errorDetail } from '@/lib/utils'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** The tracks in a downloaded playlist's file. `tracks` is null until the first download has written one. */
export async function GET(request: Request) {
  const asked = new URL(request.url).searchParams.get('url') || ''
  try {
    // Only a playlist on the list is read, by the address it is listed under.
    const url = (await readPlaylistUrls()).find(
      (item) => canonicalKey(item) === canonicalKey(asked),
    )
    if (!url)
      return NextResponse.json(
        { error: 'That playlist is no longer on the list. Go back to Playlists.' },
        { status: 404 },
      )
    const settings = await readSettings()
    return NextResponse.json(
      { tracks: await readPlaylistTracks(settings.playlistM3uDir, url) },
      { headers: { 'Cache-Control': 'no-store' } },
    )
  } catch (error) {
    return NextResponse.json(
      {
        error: configMessage(
          error,
          'The playlist file could not be read. Check that the playlist folder is readable, then try again.',
        ),
        detail: errorDetail(error),
      },
      { status: 500 },
    )
  }
}
