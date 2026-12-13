import type { StatusSnapshot } from '@/lib/api'

/**
 * The status without the playlists being removed. A removal is shown at once,
 * before the server confirms it, and every status read while it is on its way
 * still holds the playlist: this keeps it out of what the page shows.
 */
export function withoutPlaylists(data: StatusSnapshot, urls: ReadonlySet<string>): StatusSnapshot {
  if (urls.size === 0) return data
  const playlists = data.playlists.filter((playlist) => !urls.has(playlist.url))
  const hidden = data.playlists.length - playlists.length
  if (hidden === 0) return data
  return {
    ...data,
    playlists,
    summary: { ...data.summary, total: Math.max(0, data.summary.total - hidden) },
  }
}

/**
 * Keeps answers in the order their reads were asked. A read that is answered
 * after a later read has been shown (a poll overtaken by the read that follows
 * an action) would put an older state back on the page: `current` says no to it.
 */
export function inOrder() {
  let asked = 0
  let shown = 0
  return {
    /** Call when a read is sent. */
    ask: () => ++asked,
    /** Call when it is answered: whether to show the answer. */
    current(turn: number) {
      if (turn < shown) return false
      shown = turn
      return true
    },
  }
}
