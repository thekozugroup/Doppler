'use client'

import * as React from 'react'
import { Check, Minus, Plus, Sort } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { errorMessage } from '@/lib/api'
import {
  otherProvider,
  providerName,
  type CompareRow,
  type Comparison,
  type Pair,
} from '@/lib/bridge/types'
import { formatCount, formatRelativeInline } from '@/lib/format'
import { readBridge } from './api'
import { TrackText } from './track'

const ICON: Record<CompareRow['state'], typeof Check> = {
  same: Check,
  moved: Sort,
  missing: Plus,
  extra: Minus,
}

export function ComparePanel({
  pair,
  reconnect,
  held,
  checkingSelf,
  waiting,
  onClose,
  onCheck,
}: {
  pair: Pair
  /** The services to reconnect before the pair can be checked. Empty when both are connected. */
  reconnect: string
  /** Another action is running on the page; Check now waits for it. */
  held: boolean
  /** The running action is a check of this pair. */
  checkingSelf: boolean
  /** This pair's first check starts by itself when the running action ends. */
  waiting: boolean
  onClose(): void
  onCheck(): void
}) {
  const [data, setData] = React.useState<Comparison | null>(null)
  const [error, setError] = React.useState('')
  const [all, setAll] = React.useState(false)
  const [loading, setLoading] = React.useState(true)
  // Only the answer to the latest request is shown.
  const request = React.useRef(0)
  const load = React.useCallback(async () => {
    const mine = ++request.current
    setLoading(true)
    // The last error stays while the retry runs, so its button stays too,
    // shows that it is working, and keeps keyboard focus.
    try {
      const result = await readBridge<Comparison>(
        `?compare=${encodeURIComponent(pair.id)}`,
        'The comparison could not be loaded. Try again.',
      )
      if (mine === request.current) {
        setData(result)
        setError('')
      }
    } catch (err) {
      if (mine === request.current)
        setError(errorMessage(err, 'The comparison could not be loaded. Try again.'))
    } finally {
      if (mine === request.current) setLoading(false)
    }
  }, [pair.id])
  // Read again when a check of this pair ends: there is then something new to compare.
  React.useEffect(() => {
    void load()
    return () => {
      request.current += 1
    }
  }, [load, checkingSelf])
  const differences = data ? data.moved + data.missing + data.extra : 0
  const rows = data ? (all ? data.rows : data.rows.filter((row) => row.state !== 'same')) : []
  const source = providerName(pair.source)
  const destination = providerName(otherProvider(pair.source))
  // Labels name the services, so nobody has to remember which one leads.
  const label: Record<CompareRow['state'], string> = {
    same: 'Same position',
    moved: 'Different position',
    missing: `Missing from ${destination}`,
    extra: `Only on ${destination}`,
  }
  const absent = <span className="track-meta">Not in this playlist</span>
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle>Compare “{pair.name}”</DialogTitle>
          <DialogDescription>
            {data && !data.checkedAt
              ? ''
              : `Both playlists as they were at the last check that finished${data?.checkedAt ? `, ${formatRelativeInline(data.checkedAt)}` : ''}. `}
            Track order is shown for information. Playlist sync does not reorder tracks.
          </DialogDescription>
        </DialogHeader>
        {error ? (
          <div role="alert" className="space-y-3">
            <p className="form-error">{error}</p>
            <Button variant="secondary" size="sm" pending={loading} onClick={() => void load()}>
              {loading ? 'Loading…' : 'Try again'}
            </Button>
          </div>
        ) : null}
        {!data && !error ? (
          <div className="space-y-2" aria-busy="true" aria-label="Loading comparison">
            <Skeleton className="h-10" />
            <Skeleton className="h-10" />
            <Skeleton className="h-10" />
          </div>
        ) : null}
        {data && !data.checkedAt ? (
          <div className="review-empty">
            <p>No check of this pair has finished yet, so there is nothing to compare.</p>
            {pair.error && !reconnect ? <p className="form-error mt-2">{pair.error}</p> : null}
            {reconnect ? (
              <p className="mt-2">
                Close this dialog and reconnect {reconnect} under Connections, then select Check
                now.
              </p>
            ) : checkingSelf || waiting ? (
              <p role="status" className="mt-2">
                {checkingSelf
                  ? 'This pair is being checked. The comparison appears when the check finishes.'
                  : 'This pair will be checked when the running action finishes.'}
              </p>
            ) : (
              <>
                <Button
                  className="mt-4"
                  busy={held}
                  aria-describedby={held ? 'compare-held' : undefined}
                  onClick={onCheck}
                >
                  Check now
                </Button>
                {held ? (
                  <p id="compare-held" className="mt-2">
                    Another action is running. Check this pair when it finishes.
                  </p>
                ) : null}
              </>
            )}
          </div>
        ) : null}
        {data?.checkedAt ? (
          <>
            <div className="compare-summary">
              <p>
                <span translate="no">{source}</span> {formatCount(data.sourceCount, 'track')},{' '}
                <span translate="no">{destination}</span>{' '}
                {formatCount(data.destinationCount, 'track')}.{' '}
                {differences
                  ? [
                      data.missing ? `${data.missing} missing from ${destination}` : '',
                      data.extra ? `${data.extra} only on ${destination}` : '',
                      data.moved ? `${data.moved} in a different position` : '',
                    ]
                      .filter(Boolean)
                      .join(', ') + '.'
                  : 'No differences.'}
              </p>
              <Button variant="secondary" size="sm" onClick={() => setAll(!all)}>
                {all ? 'Show differences only' : 'Show all tracks'}
              </Button>
            </div>
            {/* Focusable, so the table can be scrolled from the keyboard. */}
            <div
              className="review-scroll -outline-offset-2"
              tabIndex={0}
              role="region"
              aria-label="Track comparison"
            >
              {!rows.length ? (
                <p className="review-empty">
                  Both playlists hold the same tracks in the same order.
                </p>
              ) : (
                <table className="compare-table">
                  <thead>
                    <tr>
                      <th scope="col" className="w-10 text-right">
                        <span className="sr-only">Position on {source}</span>
                        <span aria-hidden="true">#</span>
                      </th>
                      <th scope="col">
                        <span translate="no">{source}</span>
                      </th>
                      <th scope="col" className="w-10 text-right">
                        <span className="sr-only">Position on {destination}</span>
                        <span aria-hidden="true">#</span>
                      </th>
                      <th scope="col">
                        <span translate="no">{destination}</span>
                      </th>
                      <th scope="col" className="md:w-52">
                        Status
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((row, index) => {
                      const Icon = ICON[row.state]
                      return (
                        <tr key={index} className={`compare-${row.state}`}>
                          <td className="tnum text-right text-muted-foreground">
                            {row.sourcePosition ?? ''}
                          </td>
                          <td>
                            <span className="compare-service" translate="no">
                              {source}
                            </span>
                            {row.source ? <TrackText track={row.source} /> : absent}
                          </td>
                          <td className="tnum text-right text-muted-foreground">
                            {row.destinationPosition ?? ''}
                          </td>
                          <td>
                            <span className="compare-service" translate="no">
                              {destination}
                            </span>
                            {row.destination ? <TrackText track={row.destination} /> : absent}
                          </td>
                          <td>
                            <span className="compare-state">
                              <Icon className="size-3.5" />
                              {label[row.state]}
                            </span>
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              )}
            </div>
          </>
        ) : null}
      </DialogContent>
    </Dialog>
  )
}
