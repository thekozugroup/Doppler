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

/*
 * The two playlists drawn as two columns of thin lines, one line per track in
 * playlist order, Apple Music on the left. A gap means the track is not on
 * that service. The colour says what a sync would do; the legend says it in
 * words, with counts, so the picture is never the only place it is said.
 */
export function SongLines({ rows }: { rows: SongRow[] }) {
  const counts = countStates(rows)
  const shown = SONG_STATES.filter((state) => counts[state] > 0)
  const summary = shown
    .map((state) => `${counts[state]} ${STATE_LABEL[state].toLowerCase()}`)
    .join(', ')
  // Up to 5px a track; a long playlist gets thinner lines before it gets taller.
  const height = Math.max(rows.length * 2, Math.min(rows.length * 5, 240))
  return (
    <figure className="song-lines">
      <div
        role="img"
        aria-label={`${formatCount(rows.length, 'track')} across both playlists: ${summary}.`}
        className="lines-picture"
      >
        {(['apple', 'youtube'] as const).map((service) => (
          <div key={service} className="lines-column">
            <p className="lines-label" aria-hidden="true">
              <span translate="no">{providerName(service)}</span>
              <span className="tnum">{rows.filter((row) => row[service]).length}</span>
            </p>
            <div className="lines" style={{ height }}>
              {rows.map((row, index) => (
                <i key={index} data-state={row[service] ? row.state : 'absent'} />
              ))}
            </div>
          </div>
        ))}
      </div>
      <figcaption>
        <ul className="lines-legend">
          {shown.map((state) => (
            <li key={state}>
              <i data-state={state} aria-hidden="true" />
              <span className="tnum">{counts[state]}</span> {STATE_LABEL[state].toLowerCase()}
            </li>
          ))}
        </ul>
      </figcaption>
    </figure>
  )
}
