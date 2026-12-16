import { providerName } from '@/lib/bridge/types'
import { countStates, SONG_STATES, type SongRow, type SongState } from '@/lib/lines'
import { formatCount } from '@/lib/format'

/** What each colour means, in the words used by the lists further down. */
const STATE_LABEL: Record<SongState, string> = {
  conflict: 'To decide',
  add: 'To add',
  remove: 'To remove',
  moved: 'In a different position',
  only: 'On one service only',
  same: 'The same on both',
}

/** The states present in `rows`, with their counts, most pressing first. */
function present(rows: SongRow[]) {
  const counts = countStates(rows)
  return SONG_STATES.filter((state) => counts[state] > 0).map((state) => ({
    state,
    count: counts[state],
    label: STATE_LABEL[state].toLowerCase(),
  }))
}

/*
 * The two playlists drawn small, as two squares of thin lines: one line per
 * track in playlist order, Apple Music on the left. A gap means the track is
 * not on that service, and the colour says what a sync would do. It sits
 * beside the playlist's name as a picture of its state. The legend under the
 * Tracks heading says the same in words, with counts.
 */
export function SongLines({ rows }: { rows: SongRow[] }) {
  const summary = present(rows)
    .map((item) => `${item.count} ${item.label}`)
    .join(', ')
  return (
    <figure
      role="img"
      aria-label={`Both playlists, ${formatCount(rows.length, 'track')}: ${summary}.`}
      className="song-lines"
      // With many tracks there is no room for a gap between lines.
      data-dense={rows.length > 40 ? '' : undefined}
    >
      {(['apple', 'youtube'] as const).map((service) => (
        <div key={service} aria-hidden="true">
          <div className="lines-tile">
            <div className="lines">
              {rows.map((row, index) => (
                <i key={index} data-state={row[service] ? row.state : 'absent'} />
              ))}
            </div>
          </div>
          <p className="lines-label" translate="no">
            {providerName(service)}
          </p>
        </div>
      ))}
    </figure>
  )
}

/** What the line colours mean, in words, with how many tracks each applies to. */
export function SongLegend({ rows }: { rows: SongRow[] }) {
  return (
    <ul className="lines-legend">
      {present(rows).map((item) => (
        <li key={item.state}>
          <i data-state={item.state} aria-hidden="true" />
          <span className="tnum">{item.count}</span> {item.label}
        </li>
      ))}
    </ul>
  )
}
