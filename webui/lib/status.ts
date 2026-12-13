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
