'use client'

import * as React from 'react'

import { Download, Pause, Play } from '@/components/icons'
import { PageHeader } from '@/components/page-header'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Field } from '@/components/ui/field'
import { api, errorMessage, whileRetrying } from '@/lib/api'
import { cn } from '@/lib/utils'

const MAX_LINES = 2000
// How much history the fallback read asks for. The stream sends the same amount when it opens.
const HISTORY_LINES = 600

/*
 * The log view.
 *
 * The daemon writes to /config/logs/downloader.log, which both containers share,
 * so this reads a file and the web container needs no docker socket. Streaming comes
 * from Server-Sent Events, with a polling fallback if the stream cannot open.
 */
export function ActivityPage() {
  const [lines, setLines] = React.useState<string[]>([])
  const [seeded, setSeeded] = React.useState(false)
  // The route explains why there is no log, usually that the downloader has
  // not started.
  const [emptyReason, setEmptyReason] = React.useState<string | null>(null)
  // Why the log has stopped updating. Empty while it is updating.
  const [stalled, setStalled] = React.useState('')
  // The live stream failed, so the log is read again every 10 seconds.
  const [polling, setPolling] = React.useState(false)
  const [connected, setConnected] = React.useState(false)
  const [paused, setPaused] = React.useState(false)
  const [filter, setFilter] = React.useState('')
  const [follow, setFollow] = React.useState(true)

  const viewport = React.useRef<HTMLPreElement>(null)
  // Read by the stream handlers, which are set up once.
  const pausedRef = React.useRef(paused)
  const held = React.useRef<string[]>([])
  React.useEffect(() => {
    pausedRef.current = paused
    if (paused || held.current.length === 0) return
    const waiting = held.current
    held.current = []
    setLines((previous) => [...previous, ...waiting].slice(-MAX_LINES))
  }, [paused])

  // A failed playlist on the library page links here with its name as the filter.
  React.useEffect(() => {
    const wanted = new URLSearchParams(window.location.search).get('filter')
    if (wanted) setFilter(wanted)
  }, [])

  /*
   * The log has one source at a time, so no line can be shown twice. The live
   * stream sends the recent history when it opens and each new line after
   * that. If the stream cannot be opened, the same history is read again
   * every 10 seconds instead, replacing what is shown.
   */
  React.useEffect(() => {
    let source: EventSource | null = null
    let pollTimer: ReturnType<typeof setInterval> | undefined
    let stopped = false

    const read = async () => {
      if (pausedRef.current || document.hidden) return
      try {
        const result = await api.logs(HISTORY_LINES)
        if (stopped) return
        setLines(result.logs ? result.logs.split('\n') : [])
        setEmptyReason(result.logs ? null : result.message || null)
        setStalled('')
      } catch (error) {
        if (stopped) return
        // The reason is the route's own, or that the web UI gave no answer.
        setStalled(errorMessage(error, 'The log could not be read.'))
      }
      setSeeded(true)
    }
    const startPolling = () => {
      if (pollTimer || stopped) return
      setPolling(true)
      void read()
      pollTimer = setInterval(() => void read(), 10_000)
    }

    try {
      source = new EventSource('/api/logs/stream')
      source.onopen = () => {
        setConnected(true)
        setStalled('')
        setSeeded(true)
      }

      const append = (event: MessageEvent) => {
        // Lines that arrive while paused are kept and shown on Resume, so the
        // log and its download have no gap.
        if (pausedRef.current) {
          held.current.push(...String(event.data).split('\n'))
          if (held.current.length > MAX_LINES)
            held.current.splice(0, held.current.length - MAX_LINES)
          return
        }
        setLines((previous) => {
          const next = [...previous, ...String(event.data).split('\n')]
          // Bound the DOM: an all-night sync would otherwise accumulate tens of
          // thousands of nodes and make the page unresponsive.
          return next.length > MAX_LINES ? next.slice(next.length - MAX_LINES) : next
        })
      }

      // The route emits named frames (`event: log`). `onmessage` fires only
      // for unnamed ones, so the named events are bound as well.
      source.addEventListener('log', append)
      // Not a log line: why there is no log yet.
      source.addEventListener('info', (event) => setEmptyReason(String(event.data)))
      source.onmessage = append
      source.onerror = () => {
        setConnected(false)
        source?.close()
        startPolling()
      }
    } catch {
      startPolling()
    }

    return () => {
      stopped = true
      source?.close()
      if (pollTimer) clearInterval(pollTimer)
    }
  }, [])

  const visible = React.useMemo(() => {
    if (!filter.trim()) return lines
    const needle = filter.toLowerCase()
    return lines.filter((line) => line.toLowerCase().includes(needle))
  }, [lines, filter])

  React.useEffect(() => {
    if (!follow || paused) return
    const element = viewport.current
    if (element) element.scrollTop = element.scrollHeight
  }, [visible, follow, paused])

  const download = () => {
    const blob = new Blob([lines.join('\n')], { type: 'text/plain;charset=utf-8' })
    const href = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = href
    anchor.download = 'gamdl-downloader.log'
    anchor.click()
    URL.revokeObjectURL(href)
  }

  const state = paused
    ? 'Paused'
    : connected
      ? 'Live'
      : stalled
        ? `Not updating. ${whileRetrying(stalled)}`
        : polling
          ? 'Updating every 10 seconds'
          : 'Connecting…'

  return (
    <div className="page page-wide page-fill">
      <PageHeader title="Activity">
        <p
          role="status"
          className={cn(
            'status',
            !paused && connected && 'status-ok',
            !paused && !connected && Boolean(stalled) && 'status-bad',
          )}
        >
          {state}
        </p>
      </PageHeader>

      <div className="page-fill-body">
        <div className="flex flex-wrap items-end gap-2">
          {/* On a phone the field takes the full row and the buttons sit below it. */}
          <Field
            label="Show lines containing"
            htmlFor="log-filter"
            className="basis-full sm:max-w-xs sm:flex-1 sm:basis-auto"
          >
            <Input
              id="log-filter"
              type="search"
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
              autoComplete="off"
              spellCheck={false}
            />
          </Field>
          <Button
            variant="secondary"
            size="field"
            // The two buttons share a row on a phone, so the log keeps its height.
            className="flex-1 sm:flex-none"
            onClick={() => setPaused((value) => !value)}
          >
            {paused ? <Play /> : <Pause />}
            {paused ? 'Resume' : 'Pause'}
            <span className="sr-only"> updates</span>
          </Button>
          <Button
            variant="secondary"
            size="field"
            className="flex-1 sm:flex-none"
            onClick={download}
            disabled={lines.length === 0}
          >
            <Download />
            Download log
          </Button>
        </div>

        <pre
          ref={viewport}
          tabIndex={0}
          // A named region, and deliberately not a live one: the log is one
          // block of text, so each new line would have the whole of it read
          // again. The status in the page header says whether it is updating.
          role="region"
          aria-label="Downloader log output"
          onScroll={(event) => {
            const element = event.currentTarget
            // Scrolling up means "let me read"; scrolling back to the bottom
            // means "keep following". Never move the view mid-read.
            const atBottom = element.scrollHeight - element.scrollTop - element.clientHeight < 40
            setFollow(atBottom)
          }}
          className="min-h-0 flex-1 overflow-auto overscroll-contain rounded-xl border bg-muted p-4 font-mono text-caption leading-relaxed break-words whitespace-pre-wrap -outline-offset-2"
        >
          {visible.length === 0 ? (
            <span className="font-sans text-subhead text-muted-foreground">
              {stalled ? (
                // The page header says why. It is not said twice.
                'No log lines to show.'
              ) : lines.length === 0 && emptyReason ? (
                // Nothing to filter: the reason there is no log comes first.
                emptyReason
              ) : filter ? (
                // A filter matching nothing is a settled state, not a loading one.
                <>
                  No lines contain “{filter}”.{' '}
                  <Button
                    variant="link"
                    onClick={() => {
                      setFilter('')
                      // This button leaves with the message, so focus goes to the field it cleared.
                      document.getElementById('log-filter')?.focus()
                    }}
                  >
                    Show all lines
                  </Button>
                </>
              ) : seeded ? (
                'Nothing logged yet. Lines appear here as the downloader works.'
              ) : (
                'Loading the log…'
              )}
            </span>
          ) : (
            visible.join('\n')
          )}
        </pre>
      </div>
    </div>
  )
}
