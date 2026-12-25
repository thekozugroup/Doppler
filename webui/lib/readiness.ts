import type { StatusSnapshot } from '@/lib/api'

/**
 * What a download is waiting for, as the end of a sentence that starts
 * "It will start once …", or null when nothing stands in its way. Asking for a
 * check always succeeds, because the request is only left for the downloader
 * to pick up, so a message must not promise a check that cannot run yet.
 */
export function waitingFor(status: StatusSnapshot | null): string | null {
  if (!status) return null
  if (!status.downloader.alive) return 'the downloader is running'
  if (status.downloadAccount === 'unavailable') return 'the downloader can read its account files'
  if (status.downloadAccount !== 'signed-in') return 'you sign in to Apple Music for downloads'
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
