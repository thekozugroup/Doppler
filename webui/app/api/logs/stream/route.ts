// Server-Sent Events tail of the downloader log so the UI can stop polling.
// The stream stats the file once a second and only reads the bytes appended
// since the last tick; log rotation (size shrink) restarts from the top.
// Only whole lines are sent: a line still being written waits for its newline,
// so the page never shows one line as two.
//
// With `?contains=` only lines with that text are sent: first those of the
// whole log, in one `found` event that comes even when there are none.
import fsp from 'fs/promises'
import { readWholeTail, wholeLines } from '@/lib/fsx'
import { linesWith, LOG_HISTORY_LINES, LOG_MAX_LINES, WHOLE_LOG } from '@/lib/log'
import { DOWNLOADER_LOG } from '@/lib/paths'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const POLL_MS = 1000
const HEARTBEAT_MS = 15000
// One tick will never ship more than this, so a hung client cannot make us
// buffer an unbounded backlog.
const MAX_CHUNK_BYTES = 256 * 1024

function sseEvent(event: string, data: string): string {
  const body = data
    .split('\n')
    .map((line) => `data: ${line}`)
    .join('\n')
  return `event: ${event}\n${body}\n\n`
}

export async function GET(request: Request) {
  const encoder = new TextEncoder()
  const contains = new URL(request.url).searchParams.get('contains') || ''
  const search = (text: string) => linesWith(text.split('\n'), contains)
  let offset = 0
  let timer: ReturnType<typeof setTimeout> | null = null
  let lastBeat = Date.now()

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (event: string, data: string) => {
        controller.enqueue(encoder.encode(sseEvent(event, data)))
      }

      const history = await readWholeTail(DOWNLOADER_LOG, contains ? WHOLE_LOG : LOG_HISTORY_LINES)
      if (contains) {
        offset = history?.end ?? 0
        const found = history?.text ? search(history.text) : []
        send('found', found.slice(-LOG_MAX_LINES).join('\n'))
      } else if (history === null) {
        send('info', `No log file at ${DOWNLOADER_LOG} yet. Waiting for the downloader to start.`)
      } else {
        // A line still being written lies after `end`; the first tick that
        // finds it whole sends it. An empty log sends nothing.
        offset = history.end
        if (history.text) send('log', history.text)
      }

      const tick = async () => {
        if (request.signal.aborted) {
          close()
          return
        }
        try {
          const stat = await fsp.stat(DOWNLOADER_LOG).catch(() => null)
          if (stat) {
            if (stat.size < offset) offset = 0
            if (stat.size > offset) {
              const want = Math.min(stat.size - offset, MAX_CHUNK_BYTES)
              const handle = await fsp.open(DOWNLOADER_LOG, 'r')
              try {
                const buffer = Buffer.alloc(want)
                const { bytesRead } = await handle.read(buffer, 0, want, offset)
                const lines = wholeLines(buffer.subarray(0, bytesRead), MAX_CHUNK_BYTES)
                if (lines) {
                  offset += lines.bytes
                  const text = contains ? search(lines.text).join('\n') : lines.text
                  if (text || !contains) send('log', text)
                }
              } finally {
                await handle.close()
              }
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
      timer = setTimeout(tick, POLL_MS)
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
