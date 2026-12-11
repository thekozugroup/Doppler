'use client'

import * as React from 'react'
import { ArrowDownUp, Check, Minus, Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  otherProvider,
  providerName,
  type CompareRow,
  type Comparison,
  type Pair,
} from '@/lib/bridge/types'
import { count, getJson, message, relative } from './api'
import { TrackText } from './track'

const STATE: Record<CompareRow['state'], { label: string; icon: typeof Check }> = {
  same: { label: 'In order', icon: Check },
  moved: { label: 'Out of order', icon: ArrowDownUp },
  missing: { label: 'Not on following', icon: Plus },
  extra: { label: 'Only on following', icon: Minus },
}

export function ComparePanel({ pair, onClose }: { pair: Pair; onClose(): void }) {
  const [data, setData] = React.useState<Comparison | null>(null)
  const [error, setError] = React.useState('')
  const [all, setAll] = React.useState(false)
  React.useEffect(() => {
    let live = true
    getJson<Comparison>(`?compare=${encodeURIComponent(pair.id)}`)
      .then((result) => live && setData(result))
      .catch((err) => live && setError(message(err, 'Could not load the comparison. Try again.')))
    return () => {
      live = false
    }
  }, [pair.id])
  const differences = data ? data.moved + data.missing + data.extra : 0
  const rows = data ? (all ? data.rows : data.rows.filter((row) => row.state !== 'same')) : []
  const source = providerName(pair.source)
  const destination = providerName(otherProvider(pair.source))
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="flex max-h-[90dvh] flex-col sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle>Compare {pair.name}</DialogTitle>
          <DialogDescription>
            Both playlists as they were at the last check
            {data?.checkedAt ? ` (${relative(data.checkedAt)})` : ''}. Order differences are shown
            for information; sync does not reorder tracks.
          </DialogDescription>
        </DialogHeader>
        {error && (
          <p role="alert" className="form-error">
            {error}
          </p>
        )}
        {!data && !error && (
          <div className="space-y-2" aria-busy="true" aria-label="Loading comparison">
            <Skeleton className="h-10" />
            <Skeleton className="h-10" />
            <Skeleton className="h-10" />
          </div>
        )}
        {data && !data.checkedAt && (
          <p className="review-empty">This pair has not been checked yet. Close this and choose Check now.</p>
        )}
        {data?.checkedAt && (
          <>
            <div className="compare-summary">
              <dl>
                <div>
                  <dt>
                    <span translate="no">{source}</span>
                  </dt>
                  <dd>{count(data.sourceCount, 'track')}</dd>
                </div>
                <div>
                  <dt>
                    <span translate="no">{destination}</span>
                  </dt>
                  <dd>{count(data.destinationCount, 'track')}</dd>
                </div>
                <div>
                  <dt>Out of order</dt>
                  <dd>{data.moved}</dd>
                </div>
                <div>
                  <dt>Not on following</dt>
                  <dd>{data.missing}</dd>
                </div>
                <div>
                  <dt>Only on following</dt>
                  <dd>{data.extra}</dd>
                </div>
              </dl>
              <Button variant="outline" size="sm" aria-pressed={all} onClick={() => setAll(!all)}>
                {all ? 'Show differences only' : 'Show all tracks'}
              </Button>
            </div>
            <div className="review-scroll">
              {!rows.length ? (
                <p className="review-empty">
                  {differences
                    ? 'No rows to show.'
                    : 'No differences. Both playlists hold the same tracks in the same order.'}
                </p>
              ) : (
                <table className="compare-table">
                  <thead>
                    <tr>
                      <th scope="col" className="w-10 text-right">#</th>
                      <th scope="col">
                        <span translate="no">{source}</span>
                      </th>
                      <th scope="col" className="w-10 text-right">#</th>
                      <th scope="col">
                        <span translate="no">{destination}</span>
                      </th>
                      <th scope="col" className="w-40">Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((row, index) => {
                      const Icon = STATE[row.state].icon
                      return (
                        <tr key={index} className={`compare-${row.state}`}>
                          <td className="tnum text-right text-muted-foreground">{row.sourcePosition ?? ''}</td>
                          <td>{row.source ? <TrackText track={row.source} /> : <span className="track-meta">—</span>}</td>
                          <td className="tnum text-right text-muted-foreground">{row.destinationPosition ?? ''}</td>
                          <td>{row.destination ? <TrackText track={row.destination} /> : <span className="track-meta">—</span>}</td>
                          <td>
                            <span className="compare-state">
                              <Icon className="size-3.5 shrink-0" aria-hidden="true" />
                              {STATE[row.state].label}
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
        )}
      </DialogContent>
    </Dialog>
  )
}
