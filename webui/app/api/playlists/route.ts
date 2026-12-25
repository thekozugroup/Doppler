import { NextResponse } from 'next/server'
import { configMessage } from '@/lib/fsx'
import { readJson } from '@/lib/body'
import { canonicalKey, fetchPlaylistMetadata, isPlaylistUrl, normalizeUrl } from '@/lib/apple-music'
import { requestSync } from '@/lib/control'
import { jsonWithEtag } from '@/lib/etag'
import { readSettings } from '@/lib/settings'
import {
  addPlaylistUrl,
  buildPlaylistViews,
  removePlaylistUrl,
  removeStatusEntry,
  writeNameCacheEntry,
} from '@/lib/store'
import { errorDetail } from '@/lib/utils'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function GET(request: Request) {
  try {
    const settings = await readSettings()
    const playlists = await buildPlaylistViews(settings.playlistM3uDir)
    return jsonWithEtag(request, { playlists })
  } catch (error) {
    return NextResponse.json(
      {
        error: configMessage(
          error,
          'The playlist list could not be read. Check that the config folder is readable, then try again.',
        ),
        detail: errorDetail(error),
      },
      { status: 500 },
    )
  }
}

export async function POST(request: Request) {
  let url: string
  try {
    const body = (await readJson(request, 10_000)) as { url?: unknown }
    // Store the normalized form so playlists.txt, the status file and the name
    // cache all key on the same string the daemon will see.
    url = normalizeUrl(typeof body?.url === 'string' ? body.url : '')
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
          'That is not a playlist link. Album, song and artist links cannot be added. In Apple Music, open the playlist and choose Share, then Copy Link.',
        detail: 'Expected https://music.apple.com/<storefront>/playlist/<name>/pl.<id>',
      },
      { status: 400 },
    )
  }

  try {
    const result = await addPlaylistUrl(url)
    if (!result.added) {
      return NextResponse.json(
        {
          error: 'That playlist is already on the Playlists page.',
          detail: `Already configured as ${normalizeUrl(result.duplicate || url)}`,
          key: canonicalKey(url),
        },
        { status: 409 },
      )
    }
  } catch (error) {
    return NextResponse.json(
      {
        error: configMessage(
          error,
          'The playlist was not added because the web UI could not write to its config folder. Check that the folder is writable, then try again.',
        ),
        detail: errorDetail(error),
      },
      { status: 500 },
    )
  }

  // Resolve the Apple title exactly once, at add time. Failure is non-fatal:
  // the slug name stands in until the daemon records the real one.
  let name: string | undefined
  try {
    const meta = await fetchPlaylistMetadata(url, 5000)
    if (meta.name || meta.songCount !== undefined) {
      await writeNameCacheEntry(url, meta)
      name = meta.name
    }
  } catch {
    // ignored — see above
  }

  try {
    await requestSync([url])
  } catch (error) {
    // The playlist is saved; it will sync on the next scheduled cycle anyway.
    return NextResponse.json(
      {
        url: normalizeUrl(url),
        name: name || null,
        syncRequested: false,
        detail: errorDetail(error),
      },
      { status: 201 },
    )
  }

  return NextResponse.json(
    { url: normalizeUrl(url), name: name || null, syncRequested: true },
    { status: 201 },
  )
}

export async function DELETE(request: Request) {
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
  if (!url) {
    return NextResponse.json(
      { error: 'Paste an Apple Music playlist link first.', detail: 'Pass {"url": "..."}' },
      { status: 400 },
    )
  }

  try {
    const { removed } = await removePlaylistUrl(url)
    if (!removed.length) {
      return NextResponse.json(
        {
          error: 'That playlist is no longer on the list. Go back to Playlists.',
        },
        { status: 404 },
      )
    }
    for (const entry of removed) {
      await removeStatusEntry(entry)
    }
    return NextResponse.json({ removed: removed.map(normalizeUrl) })
  } catch (error) {
    return NextResponse.json(
      {
        error: configMessage(
          error,
          'The playlist was not removed because the web UI could not write to its config folder. Check that the folder is writable, then try again.',
        ),
        detail: errorDetail(error),
      },
      { status: 500 },
    )
  }
}
