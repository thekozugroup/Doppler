import { createHash } from 'node:crypto'
import type { Match, Track } from './types.ts'

export function normalize(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(
      /\b(official\s*(music\s*)?(video|audio)|lyrics?|provided to youtube by[^\n]*)\b/g,
      '',
    )
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}
export function sameTrack(a: Track, b: Track): boolean {
  if (a.isrc && b.isrc) return a.isrc.toUpperCase() === b.isrc.toUpperCase()
  return (
    normalize(a.title) === normalize(b.title) &&
    normalize(a.artist) === normalize(b.artist)
  )
}
export function scoreMatch(source: Track, candidate: Track): number {
  if (source.isrc && candidate.isrc)
    return source.isrc.toUpperCase() === candidate.isrc.toUpperCase() ? 1 : 0
  if (normalize(source.title) !== normalize(candidate.title)) return 0
  const artist = normalize(source.artist).replace(/ topic$/, '')
  const targetArtist = normalize(candidate.artist).replace(/ topic$/, '')
  if (!artist || !targetArtist || artist !== targetArtist) return 0.4
  if (
    source.duration &&
    candidate.duration &&
    Math.abs(source.duration - candidate.duration) > 8
  )
    return 0.5
  return 0.95
}
export function chooseMatch(source: Track, candidates: Track[]): Match {
  const ranked = candidates
    .map((track) => ({ track, score: scoreMatch(source, track) }))
    .sort((a, b) => b.score - a.score)
  const first = ranked[0]
  const confident =
    first &&
    first.score >= 0.9 &&
    (!ranked[1] || first.score - ranked[1].score >= 0.1)
  return {
    source,
    target: confident ? first.track : undefined,
    candidates: ranked.slice(0, 5).map((item) => item.track),
    reason: confident
      ? undefined
      : candidates.length
        ? 'Choose the correct recording'
        : 'No recording found',
  }
}
export function fingerprint(tracks: Track[]): string {
  return createHash('sha256')
    .update(
      JSON.stringify(tracks.map((t) => [t.id, t.entryId, t.title, t.artist])),
    )
    .digest('hex')
}
