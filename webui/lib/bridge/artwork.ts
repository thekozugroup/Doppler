/*
 * Cover images are loaded by the browser straight from the music services.
 * Only addresses on their image hosts are kept, the same hosts the content
 * security policy in next.config.js allows.
 */
const HOSTS = [
  /(^|\.)mzstatic\.com$/,
  /^i\.ytimg\.com$/,
  /\.ggpht\.com$/,
  /\.googleusercontent\.com$/,
]

/** A square cover address at `size` pixels, or nothing if the value is not one. */
export function artworkUrl(raw: unknown, size = 160): string | undefined {
  if (typeof raw !== 'string' || !raw) return undefined
  // Apple sends a template: …/{w}x{h}bb.{f}
  const filled = raw
    .replace(/\{w\}/g, String(size))
    .replace(/\{h\}/g, String(size))
    .replace(/\{f\}/g, 'jpg')
  try {
    const url = new URL(filled)
    if (url.protocol !== 'https:' || !HOSTS.some((host) => host.test(url.hostname)))
      return undefined
    return url.href
  } catch {
    return undefined
  }
}

/** The first cover found among `tracks`. */
export const firstArtwork = (tracks: Array<{ artwork?: string }>): string | undefined =>
  tracks.find((track) => track.artwork)?.artwork
