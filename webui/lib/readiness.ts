import type { StatusSnapshot } from '@/lib/api'

/**
 * A check can be consumed while sign-in is missing. Retrying the check is
 * safe. Adding the playlist a second time is unnecessary.
 */
export function waitingFor(status: StatusSnapshot | null): string | null {
  if (!status) return null
  if (!status.downloader.alive) return 'Start the downloader, then check downloads again.'
  if (status.downloadAccount === 'unavailable')
    return 'Check the config folder permissions, then check downloads again.'
  if (status.downloadAccount !== 'signed-in')
    return 'Sign in to Apple Music in Settings, then check downloads again.'
  return null
}

/**
 * Whether the sign-in for downloads matters to this person. Someone who only
 * syncs playlists between the services downloads nothing, and is not told that
 * something is wrong. With nothing set up yet, it is the first thing to do.
 */
export const downloadsMatter = (downloads: number, syncs: number) => downloads > 0 || syncs === 0

/**
 * The same, from what a page has read so far. Undefined until the syncs are
 * known: neither answer is shown for a moment and then taken back.
 */
export const downloadsNeeded = (
  downloads: number,
  bridge: { snapshot: { pairs: unknown[] } | null; error: string },
): boolean | undefined =>
  downloads > 0
    ? true
    : bridge.snapshot
      ? downloadsMatter(downloads, bridge.snapshot.pairs.length)
      : bridge.error
        ? false
        : undefined
