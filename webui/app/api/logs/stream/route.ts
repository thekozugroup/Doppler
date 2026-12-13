// Server-Sent Events tail of the downloader log so the UI can stop polling.
// The stream stats the file once a second and only reads the bytes appended
// since the last tick; log rotation (size shrink) restarts from the top.
// Only whole lines are sent: a line still being written waits for its newline,
// so the page never shows one line as two.
import fsp from 'fs/promises'
import { readTextTail } from '@/lib/fsx'
import { LOG_HISTORY_LINES } from '@/lib/log'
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

async function endsWithNewline(file: string, size: number): Promise<boolean> {
  const handle = await fsp.open(file, 'r').catch(() => null)
  if (!handle) return true
  try {
    const byte = Buffer.alloc(1)
    await handle.read(byte, 0, 1, size - 1)
    return byte[0] === 0x0a
  } finally {
    await handle.close()
  }
}

export async function GET(request: Request) {
  const encoder = new TextEncoder()
  let offset = 0
  let timer: ReturnType<typeof setTimeout> | null = null
  let lastBeat = Date.now()

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (event: string, data: string) => {
        controller.enqueue(encoder.encode(sseEvent(event, data)))
      }

      const initial = await readTextTail(DOWNLOADER_LOG, LOG_HISTORY_LINES)
      if (initial === null) {
        send('info', `No log file at ${DOWNLOADER_LOG} yet. Waiting for the downloader to start.`)
      } else {
        // The history ends at the last newline. Anything after it is a line
        // still being written, which the first tick sends once it is whole.
        const size = (await fsp.stat(DOWNLOADER_LOG).catch(() => null))?.size ?? 0
        const last = initial.slice(initial.lastIndexOf('\n') + 1)
        const partial = size > 0 && !(await endsWithNewline(DOWNLOADER_LOG, size)) ? last : ''
        offset = size - Buffer.byteLength(partial)
        const whole = partial
          ? initial.slice(0, Math.max(0, initial.length - partial.length - 1))
          : initial
        if (whole || !partial) send('log', whole)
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
                const end = buffer.subarray(0, bytesRead).lastIndexOf(0x0a)
                if (end >= 0) {
                  // Up to the last newline, without it: each frame is whole lines.
                  offset += end + 1
                  send('log', buffer.toString('utf-8', 0, end))
                } else if (bytesRead === MAX_CHUNK_BYTES) {
                  // One line longer than a whole chunk: sent in pieces instead of never.
                  offset += bytesRead
                  send('log', buffer.toString('utf-8', 0, bytesRead))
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
