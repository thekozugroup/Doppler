'use client'

import * as React from 'react'

import { Download, Pause, Play } from '@/components/icons'
import { PageHeader } from '@/components/page-header'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Field } from '@/components/ui/field'
import { api, errorMessage, whileRetrying } from '@/lib/api'
import { formatCount } from '@/lib/format'
import { linesWith, LOG_HISTORY_LINES, LOG_MAX_LINES } from '@/lib/log'
import { cn } from '@/lib/utils'

// The log is searched once typing pauses for this long.
const SEARCH_DELAY_MS = 250
const READ_AGAIN_MS = 10_000

// Bounds the DOM: an all-night sync would otherwise add tens of thousands of lines.
const added = (previous: string[], more: string[]) => [...previous, ...more].slice(-LOG_MAX_LINES)
const split = (text: string) => (text ? text.split('\n') : [])

/** Lines of the log: its last ones, or those of the whole log that contain a text. */
interface Lines {
  filter: string
  lines: string[]
  /** How far the log was read for them. A stream opened again goes on from there. */
  after: string
  /** How many lines were found when the log was searched, before new ones came. */
  matches: number
}

/** Whether the tab is in the background. */
function useHidden(): boolean {
  const [hidden, setHidden] = React.useState(false)
  React.useEffect(() => {
    const read = () => setHidden(document.hidden)
    read()
    document.addEventListener('visibilitychange', read)
    return () => document.removeEventListener('visibilitychange', read)
  }, [])
  return hidden
}

/**
 * The log, over one connection at a time: a browser allows six to a server, so
 * a page that held more, or held one while it is not looked at, would block the
 * others. The page itself holds only the end of the log, which can be too short
 * to have the reason of a failure, so a filter is a new stream that searches the
 * whole log. While paused or in the background nothing is read, and what was
 * missed comes when the stream goes on.
 */
function useLog(filter: string, paused: boolean) {
  const [all, setAll] = React.useState<Lines | null>(null)
  const [found, setFound] = React.useState<Lines | null>(null)
  // The route explains why there is no log, usually that the downloader has
  // not started.
  const [emptyReason, setEmptyReason] = React.useState('')
  // Why the log has stopped updating. Empty while it is updating.
  const [stalled, setStalled] = React.useState('')
  // The live stream failed, so the log is read again every 10 seconds.
  const [polling, setPolling] = React.useState(false)
  const [connected, setConnected] = React.useState(false)
  const hidden = useHidden()

  // The filter to search for. Clearing it needs no wait.
  const [wanted, setWanted] = React.useState('')
  const text = filter.trim() ? filter : ''
  React.useEffect(() => {
    const wait = setTimeout(() => setWanted(text), text ? SEARCH_DELAY_MS : 0)
    return () => clearTimeout(wait)
  }, [text])

  // What is there already, for the effect below, which must not run for each line.
  const have = React.useRef<Lines | null>(null)
  React.useEffect(() => {
    have.current = wanted ? found : all
  })

  // Back from the background or a pause, the stream is tried again.
  React.useEffect(() => {
    if (!hidden && !paused) setPolling(false)
  }, [hidden, paused])

  React.useEffect(() => {
    const known = have.current?.filter === wanted ? have.current : null
    // While paused a new search is still answered, once.
    if (hidden || (paused && known)) return
    const show = wanted ? setFound : setAll
    let stopped = false

    if (polling) {
      const read = async () => {
        try {
          const result = await api.logs(wanted ? LOG_MAX_LINES : LOG_HISTORY_LINES, wanted)
          if (stopped) return
          const lines = split(result.logs)
          show({ filter: wanted, lines, after: '', matches: lines.length })
          setEmptyReason(result.message || '')
          setStalled('')
        } catch (error) {
          // The reason is the route's own, or that the web UI gave no answer.
          if (!stopped) setStalled(errorMessage(error, 'The log could not be loaded.'))
        }
      }
      void read()
      const timer = paused ? undefined : setInterval(() => void read(), READ_AGAIN_MS)
      return () => {
        stopped = true
        clearInterval(timer)
      }
    }

    const query = new URLSearchParams()
    if (wanted) query.set('contains', wanted)
    if (known?.after) query.set('after', known.after)
    const source = new EventSource(`/api/logs/stream${query.size ? `?${query}` : ''}`)
    source.onopen = () => {
      setConnected(true)
      setStalled('')
    }
    source.addEventListener('found', (event: MessageEvent<string>) => {
      const lines = split(event.data)
      show({ filter: wanted, lines, after: event.lastEventId, matches: lines.length })
      setEmptyReason('')
      if (paused) source.close()
    })
    source.addEventListener('log', (event: MessageEvent<string>) => {
      show(
        (last) =>
          last && {
            ...last,
            lines: added(last.lines, split(event.data)),
            after: event.lastEventId,
          },
      )
      setEmptyReason('')
    })
    // Not a log line: why there is no log yet.
    source.addEventListener('info', (event: MessageEvent<string>) => setEmptyReason(event.data))
    source.onerror = () => {
      source.close()
      setConnected(false)
      setPolling(true)
    }
    return () => source.close()
  }, [wanted, paused, hidden, polling])

  // Until the whole log has been searched, the lines that are here are.
  const searched = found && found.filter === text ? found.lines : null
  const lines = React.useMemo(
    () => (text ? (searched ?? linesWith(all?.lines ?? [], text)) : (all?.lines ?? [])),
    [text, searched, all],
  )
  return {
    lines,
    /** Whether the lines are the answer, not what is shown until it is here. */
    ready: Boolean(text ? searched : all),
    /** What the search found, for a screen reader. New lines do not change it. */
    result:
      text && found && searched
        ? `${found.matches ? formatCount(found.matches, 'line contains', 'lines contain') : 'No lines contain'} “${text}”.`
        : '',
    emptyReason,
    stalled,
    polling,
    connected,
  }
}

/*
 * The log view.
 *
 * The daemon writes to /config/logs/downloader.log, which both containers share,
 * so this reads a file and the web container needs no docker socket. Streaming comes
 * from Server-Sent Events, with a polling fallback if the stream cannot open.
 */
export function ActivityPage() {
  const [paused, setPaused] = React.useState(false)
  const [filter, setFilter] = React.useState('')
  const [follow, setFollow] = React.useState(true)
  const { lines, ready, result, emptyReason, stalled, polling, connected } = useLog(filter, paused)
  const viewport = React.useRef<HTMLPreElement>(null)

  // A failed playlist on the library page links here with its name as the filter.
  React.useEffect(() => {
    const wanted = new URLSearchParams(window.location.search).get('filter')
    if (wanted) setFilter(wanted)
  }, [])

  React.useEffect(() => {
    if (!follow || paused) return
    const element = viewport.current
    if (element) element.scrollTop = element.scrollHeight
  }, [lines, follow, paused])

  const state = paused
    ? 'Log: paused'
    : connected
      ? 'Log: live'
      : stalled
        ? `Log: not updating. ${whileRetrying(stalled)}`
        : polling
          ? 'Log: updating every 10 seconds'
          : 'Log: connecting…'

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
          {/* The whole current log, also while a filter is set. */}
          <Button asChild variant="secondary" size="field" className="flex-1 sm:flex-none">
            <a href="/api/logs?file=1" download="gamdl-downloader.log">
              <Download />
              Download log
            </a>
          </Button>
        </div>

        {/* The log itself is not a live region. */}
        <p role="status" className="sr-only">
          {result}
        </p>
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
          className="min-h-0 flex-1 overflow-auto overscroll-contain rounded-lg bg-muted p-4 font-mono text-caption leading-relaxed break-words whitespace-pre-wrap -outline-offset-2"
        >
          {lines.length === 0 ? (
            <span className="font-sans text-subhead text-muted-foreground">
              {stalled && !ready ? (
                // The page header says why. It is not said twice.
                filter.trim() ? (
                  'The log could not be searched.'
                ) : (
                  'No log lines to show.'
                )
              ) : emptyReason ? (
                // Nothing to filter: the reason there is no log comes first.
                emptyReason
              ) : filter.trim() && !ready ? (
                'Searching the log…'
              ) : filter.trim() ? (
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
              ) : ready ? (
                'Nothing logged yet. Lines appear here as the downloader works.'
              ) : (
                'Loading the log…'
              )}
            </span>
          ) : (
            lines.join('\n')
          )}
        </pre>
      </div>
    </div>
  )
}
