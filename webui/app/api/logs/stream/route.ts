// Server-Sent Events tail of the downloader log so the UI can stop polling.
// The stream stats the file once a second and only reads the bytes appended
// since the last tick; a new file (log rotation) is read from its top.
// Only whole lines are sent: a line still being written waits for its newline,
// so the page never shows one line as two.
//
// - `found`: comes first and replaces what the page shows. The last lines of
//   the log or, with `?contains=`, the lines of the whole log with that text.
// - `log`: lines that came after that, only those with the text.
// - `info`: why there is no log.
//
// The id of an event names the file and the place in it that was read. A page
// that closed its stream passes the last one as `?after=`, and gets what it has
// missed as `log` instead of everything again.
import fsp from 'fs/promises'
import { openLogFile, readWholeTail, wholeLines } from '@/lib/fsx'
import { linesWith, redactLog, LOG_HISTORY_LINES, LOG_MAX_LINES, WHOLE_LOG } from '@/lib/log'
import { DOWNLOADER_LOG } from '@/lib/paths'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const POLL_MS = 1000
const HEARTBEAT_MS = 15000
// One tick will never ship more than this, so a hung client cannot make us
// buffer an unbounded backlog.
const MAX_CHUNK_BYTES = 256 * 1024

function sseEvent(event: string, data: string, id: string): string {
  const body = data
    .split('\n')
    .map((line) => `data: ${line}`)
    .join('\n')
  return `id: ${id}\nevent: ${event}\n${body}\n\n`
}

export async function GET(request: Request) {
  const encoder = new TextEncoder()
  const query = new URL(request.url).searchParams
  const contains = query.get('contains') || ''
  const after = query.get('after')?.match(/^(\d+)-(\d+)$/)
  const search = (text: string) => linesWith(redactLog(text).split('\n'), contains)
  let file = 0
  let offset = 0
  let timer: ReturnType<typeof setTimeout> | null = null
  let lastBeat = Date.now()

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (event: string, data: string) => {
        controller.enqueue(encoder.encode(sseEvent(event, data, `${file}-${offset}`)))
      }

      const now = await fsp.lstat(DOWNLOADER_LOG).catch(() => null)
      const missed =
        now?.isFile() && now.nlink === 1 && after && Number(after[1]) === now.ino
          ? now.size - Number(after[2])
          : -1
      file = now?.ino ?? 0
      if (missed >= 0 && missed <= MAX_CHUNK_BYTES) {
        offset = Number(after![2])
      } else {
        const history = await readWholeTail(
          DOWNLOADER_LOG,
          // One that comes back after a long time gets as much as the page holds.
          contains ? WHOLE_LOG : after ? LOG_MAX_LINES : LOG_HISTORY_LINES,
        )
        // A line still being written lies after `end`; the first tick that
        // finds it whole sends it.
        offset = history?.end ?? 0
        const lines = history?.text ? search(history.text) : []
        send('found', lines.slice(-LOG_MAX_LINES).join('\n'))
        if (history === null)
          send('info', `No log file at ${DOWNLOADER_LOG} yet. Waiting for the downloader to start.`)
      }

      const tick = async () => {
        if (request.signal.aborted) {
          close()
          return
        }
        try {
          const handle = await openLogFile(DOWNLOADER_LOG)
          if (handle) {
            try {
              const stat = await handle.stat()
              if (stat.size < offset || stat.ino !== file) offset = 0
              file = stat.ino
              if (stat.size > offset) {
                // A caller can choose an offset inside a password. Read the
                // preceding byte too and drop any incomplete first line.
                const prefix = offset > 0 ? 1 : 0
                const want = Math.min(stat.size - offset, MAX_CHUNK_BYTES)
                const buffer = Buffer.alloc(want + prefix)
                const { bytesRead } = await handle.read(buffer, 0, buffer.length, offset - prefix)
                let chunk = buffer.subarray(prefix, bytesRead)
                if (prefix && buffer[0] !== 0x0a) {
                  const end = chunk.indexOf(0x0a)
                  const skip = end < 0 ? chunk.length : end + 1
                  offset += skip
                  chunk = chunk.subarray(skip)
                }
                const lines = wholeLines(chunk, MAX_CHUNK_BYTES)
                if (lines) {
                  offset += lines.bytes
                  const text = search(lines.text).join('\n')
                  if (text || !contains) send('log', text)
                }
              }
            } finally {
              await handle.close()
            }
          }
          if (Date.now() - lastBeat >= HEARTBEAT_MS) {
            lastBeat = Date.now()
            // Comment line: keeps proxies from timing the connection out.
            controller.enqueue(encoder.encode(`: keepalive ${new Date().toISOString()}\n\n`))
          }
          timer = setTimeout(tick, POLL_MS)
        } catch {
          close()
        }
      }

      const close = () => {
        if (timer) clearTimeout(timer)
        timer = null
        try {
          controller.close()
        } catch {
          // already closed by the cancel handler
        }
      }

      request.signal.addEventListener('abort', close)
      await tick()
    },
    cancel() {
      if (timer) clearTimeout(timer)
      timer = null
    },
  })

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    },
  })
}
