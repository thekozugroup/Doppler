// The one snapshot the dashboard polls. Everything here is read from the
// filesystem the daemon shares with us — no outbound HTTP on this path, ever,
// or a slow Apple response would make the whole UI feel broken.
import { NextResponse } from 'next/server'
import { configMessage } from '@/lib/fsx'
import type { StatusSnapshot } from '@/lib/api'
import { jsonWithEtag } from '@/lib/etag'
import { readSettings } from '@/lib/settings'
import { buildPlaylistViews, heartbeatAlive, readDownloadAccount, readHeartbeat } from '@/lib/store'
import { errorDetail } from '@/lib/utils'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function GET(request: Request) {
  try {
    const settings = await readSettings()
    const [playlists, beat, downloadAccount] = await Promise.all([
      buildPlaylistViews(settings.playlistM3uDir),
      readHeartbeat(),
      readDownloadAccount(),
    ])

    const summary = {
      total: playlists.length,
      idle: 0,
      running: 0,
      complete: 0,
      partial: 0,
      failed: 0,
      songs: 0,
    }
    for (const playlist of playlists) {
      summary[playlist.status] += 1
      summary.songs += playlist.songCount || 0
    }

    // Checked against the shape the client reads.
    const snapshot: StatusSnapshot = {
      playlists,
      summary,
      downloader: {
        alive: heartbeatAlive(beat),
        lastHeartbeat: beat.iso || null,
        state: beat.state || null,
        cycle: beat.cycle ?? null,
        detail: beat.detail || '',
      },
      downloadAccount,
      ...(process.env.DOPPLER_TRIAL === '1' && { trial: true }),
      settings: {
        frequency: settings.frequency,
        outputLocation: settings.outputLocation,
        playlistM3uDir: settings.playlistM3uDir,
        songCodec: settings.songCodec,
      },
    }
    return jsonWithEtag(request, snapshot)
  } catch (error) {
    return NextResponse.json(
      {
        error: configMessage(
          error,
          'The web UI could not read its status files. Check that the config folder is readable, then try again.',
        ),
        detail: errorDetail(error),
      },
      { status: 500 },
    )
  }
}
