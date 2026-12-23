'use client'

import * as React from 'react'

import { Artwork } from '@/components/artwork'
import { Button } from '@/components/ui/button'
import { countStates, SONG_STATES, type SongRow, type SongState } from '@/lib/lines'
import { formatCount } from '@/lib/format'

export interface TrackItem {
  key: string
  /** Position in the playlist, counted from one. */
  position?: number
  artwork?: string
  title: string
  /** Artist and release, on the quieter line. */
  meta: string
  /** Colours the mark at the start of the row. The legend says what each colour means. */
  state?: SongState
  /** What will happen to the track, in words. Empty when nothing will. */
  note?: string
}

/** What each colour means, in the words used by the lists further down. */
const STATE_LABEL: Record<SongState, string> = {
  conflict: 'to decide',
  add: 'ready to add',
  remove: 'ready to remove',
  moved: 'in a different position',
  only: 'on one service only',
  same: 'the same on both',
}

/** What the marks on the rows mean, with how many tracks each applies to. */
export function TrackLegend({
  rows,
  byHand = false,
}: {
  rows: SongRow[]
  /** The person makes the removals, so they are not counted as ready. */
  byHand?: boolean
}) {
  const counts = countStates(rows)
  return (
    <ul className="track-legend">
      {SONG_STATES.filter((state) => counts[state] > 0).map((state) => (
        <li key={state}>
          <i data-state={state} aria-hidden="true" />
          <span className="tnum">{counts[state]}</span>{' '}
          {state === 'remove' && byHand ? 'to remove yourself' : STATE_LABEL[state]}
        </li>
      ))}
    </ul>
  )
}

/** Rows shown before "Show all": enough to recognise the playlist by. */
const FIRST = 8

/** The tracks of a playlist, as a music app lists them: cover, title, artist. */
export function TrackList({ items, covers }: { items: TrackItem[]; covers: boolean }) {
  const [all, setAll] = React.useState(false)
  const first = React.useRef<HTMLLIElement>(null)
  const shown = all ? items : items.slice(0, FIRST)
  return (
    <>
      <ol className="group-list">
        {shown.map((item, index) => (
          <li
            key={item.key}
            // The first row added by "Show all" takes focus, so reading continues from there.
            ref={index === FIRST ? first : undefined}
            tabIndex={index === FIRST ? -1 : undefined}
            className="song-row"
            data-state={item.state}
          >
            <span className="song-position tnum" aria-hidden={item.position ? undefined : true}>
              {item.position ?? '–'}
            </span>
            {covers ? <Artwork src={item.artwork} className="size-10" /> : null}
            <div className="min-w-0 flex-1">
              <p className="track-title">{item.title}</p>
              {item.meta ? <p className="track-meta">{item.meta}</p> : null}
            </div>
            {item.note ? <p className="song-note">{item.note}</p> : null}
          </li>
        ))}
      </ol>
      {items.length > FIRST ? (
        <Button
          variant="secondary"
          className="mt-4"
          aria-expanded={all}
          onClick={() => {
            setAll(!all)
            if (!all) requestAnimationFrame(() => first.current?.focus())
          }}
        >
          {all ? 'Show fewer' : `Show all ${formatCount(items.length, 'track')}`}
        </Button>
      ) : null}
    </>
  )
}
