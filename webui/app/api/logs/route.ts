// Logs come from the file the daemon writes into the shared volume — never
// from `docker logs`, which would require mounting the docker socket.
import { NextResponse } from 'next/server'
import { readTextTail } from '@/lib/fsx'
import { linesWith, LOG_MAX_LINES, WHOLE_LOG } from '@/lib/log'
import { DOWNLOADER_LOG } from '@/lib/paths'
import { errorDetail } from '@/lib/utils'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const MIN_LINES = 20
const DEFAULT_LINES = 200

function clampLines(value: string | null): number {
  const parsed = Number(value ?? DEFAULT_LINES)
  if (!Number.isFinite(parsed)) return DEFAULT_LINES
  return Math.min(LOG_MAX_LINES, Math.max(MIN_LINES, Math.floor(parsed)))
}

/** The whole current log, for Download log. */
async function wholeFile() {
  const log = await readTextTail(DOWNLOADER_LOG, WHOLE_LOG)
  if (log === null) return NextResponse.json({ error: 'There is no log yet.' }, { status: 404 })
  return new NextResponse(`${log}\n`, {
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Content-Disposition': 'attachment; filename="gamdl-downloader.log"',
      'Cache-Control': 'no-store',
    },
  })
}

export async function GET(request: Request) {
  const query = new URL(request.url).searchParams
  const lines = clampLines(query.get('lines'))
  // Looked for in the whole log, not in its last lines only.
  const contains = query.get('contains') || ''
  try {
    if (query.has('file')) return await wholeFile()
    const tail = await readTextTail(DOWNLOADER_LOG, contains ? WHOLE_LOG : lines)
    if (tail === null) {
      return NextResponse.json({
        logs: '',
        missing: true,
        message: `No log file at ${DOWNLOADER_LOG} yet. The downloader has not started, or the two containers do not share the /config volume.`,
        updatedAt: new Date().toISOString(),
      })
    }
    return NextResponse.json({
      logs: contains ? linesWith(tail.split('\n'), contains).slice(-lines).join('\n') : tail,
      missing: false,
      lines,
      updatedAt: new Date().toISOString(),
    })
  } catch (error) {
    return NextResponse.json(
      {
        error:
          'The log file could not be read. Check that the config folder is readable, then try again.',
        detail: errorDetail(error),
      },
      { status: 500 },
    )
  }
}
