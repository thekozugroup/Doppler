import type { Comparison, Pair, Plan, Provider, Track } from './bridge/types.ts'
import { additionReady } from './bridge/types.ts'

/*
 * One row per track across the two playlists of a pair, with what a sync
 * would do about it. The line view and the track list are both drawn from
 * these rows, so they cannot disagree.
 */
export type SongState =
  /** On both, same position. */
  | 'same'
  /** On both, different position. Sync does not reorder. */
  | 'moved'
  /** On the leading playlist only; will be added to the other. */
  | 'add'
  /** On the following playlist only; will be removed from it. */
  | 'remove'
  /** Waiting for a decision: no certain match, or a problem with the entry. */
  | 'conflict'
  /** On one playlist only, and nothing is planned for it. */
  | 'only'

export interface SongRow {
  state: SongState
  /** The track on each service, where it is there. */
  apple?: Track
  youtube?: Track
  applePosition?: number
  youtubePosition?: number
}

export const SONG_STATES: SongState[] = ['conflict', 'add', 'remove', 'moved', 'only', 'same']

export function songRows(comparison: Comparison, plan: Plan | undefined, pair: Pair): SongRow[] {
  const pending = plan?.state === 'pending' ? plan : undefined
  const additions = new Map(pending?.additions.map((match) => [match.source.id, match]))
  const removals = new Set(pending?.removals.map((track) => track.id))
  // A problem is about one entry on one side.
  const problems = new Set<string>()
  for (const issue of pending?.issues || [])
    for (const track of [issue.now, issue.was]) if (track) problems.add(`${issue.side}:${track.id}`)

  const side = (which: 'source' | 'destination'): Provider =>
    (which === 'source') === (pair.source === 'apple') ? 'apple' : 'youtube'

  return comparison.rows.map((row) => {
    let state: SongState = row.state === 'same' || row.state === 'moved' ? row.state : 'only'
    if (row.state === 'missing' && row.source) {
      const match = additions.get(row.source.id)
      if (match) state = additionReady(match) ? 'add' : 'conflict'
    }
    if (row.state === 'extra' && row.destination && removals.has(row.destination.id))
      state = 'remove'
    if (
      (row.source && problems.has(`source:${row.source.id}`)) ||
      (row.destination && problems.has(`destination:${row.destination.id}`))
    )
      state = 'conflict'
    const out: SongRow = { state }
    if (row.source) {
      out[side('source')] = row.source
      out[`${side('source')}Position`] = row.sourcePosition
    }
    if (row.destination) {
      out[side('destination')] = row.destination
      out[`${side('destination')}Position`] = row.destinationPosition
    }
    return out
  })
}

/** How many rows are in each state. */
export function countStates(rows: SongRow[]): Record<SongState, number> {
  const counts: Record<SongState, number> = {
    same: 0,
    moved: 0,
    add: 0,
    remove: 0,
    conflict: 0,
    only: 0,
  }
  for (const row of rows) counts[row.state] += 1
  return counts
}
