import { createHash } from 'node:crypto'
import { eraIssues, rankByEra } from './era.ts'
import { DEFAULT_RULES, type Rules } from './rules.ts'
import type { Match, Track } from './types.ts'

export function normalize(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/\b(official\s*(music\s*)?(video|audio)|lyrics?|provided to youtube by[^\n]*)\b/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}
/**
 * A title with the notes that do not change which recording it is removed:
 * featured artists and remaster/edition stamps. "Live", "Remix" and the like
 * stay, so different recordings never compare equal.
 */
export function titleKey(title: string): string {
  return normalize(
    title
      .replace(/[([][^)\]]*\b(feat\.?|ft\.?|featuring|with)\b[^)\]]*[)\]]/gi, ' ')
      .replace(/\s(feat\.?|ft\.?|featuring)\s.*$/i, ' ')
      .replace(
        /[([][^)\]]*\b(remaster(ed)?|mono|stereo|album version|single version|original mix|explicit|clean)\b[^)\]]*[)\]]/gi,
        ' ',
      )
      .replace(/\s[-–—]\s[^-–—]*\b(remaster(ed)?|album version|single version)\b.*$/i, ' '),
  )
}
/** Every credited artist, so "A & B" matches "A" and "A, B". */
export function artistSet(artist: string): string[] {
  return artist
    .replace(/ - Topic$/i, '')
    .split(/\s*(?:,|&|\+|·|;|\bx\b|\bfeat\.?|\bft\.?|\bfeaturing\b|\bwith\b|\band\b)\s*/i)
    .map(normalize)
    .filter(Boolean)
}
function sameArtist(a: string, b: string): boolean {
  const left = artistSet(a)
  const right = artistSet(b)
  if (!left.length || !right.length) return false
  if (normalize(a) === normalize(b)) return true
  // The lead artist of either side must be credited on the other.
  return right.includes(left[0]) || left.includes(right[0])
}
export function sameTrack(a: Track, b: Track): boolean {
  if (a.isrc && b.isrc) return a.isrc.toUpperCase() === b.isrc.toUpperCase()
  return titleKey(a.title) === titleKey(b.title) && sameArtist(a.artist, b.artist)
}
export function scoreMatch(source: Track, candidate: Track): number {
  if (source.isrc && candidate.isrc)
    return source.isrc.toUpperCase() === candidate.isrc.toUpperCase() ? 1 : 0
  if (titleKey(source.title) !== titleKey(candidate.title)) return 0
  if (!sameArtist(source.artist, candidate.artist)) return 0.4
  if (source.duration && candidate.duration && Math.abs(source.duration - candidate.duration) > 8)
    return 0.5
  return 0.95
}
export function chooseMatch(
  source: Track,
  candidates: Track[],
  rules: Rules = DEFAULT_RULES,
  keep = 8,
): Match {
  const scored = candidates.map((track) => ({
    track,
    score: scoreMatch(source, track),
  }))
  const best = Math.max(0, ...scored.map((item) => item.score))
  // Among equally good matches the original release goes first. The same
  // recording is often sold on its album and again on several compilations.
  const top = rankByEra(
    scored.filter((item) => best - item.score < 0.1).map((item) => item.track),
    rules,
  )
  const rest = scored
    .filter((item) => best - item.score >= 0.1)
    .sort((a, b) => b.score - a.score)
    .map((item) => item.track)
  let target: Track | undefined
  if (best >= 0.9 && top.length === 1) target = top[0]
  else if (best >= 0.9 && top.length > 1) {
    // A tie is only broken when exactly one candidate passes the rules, or
    // the passing ones are told apart by a known earlier release date.
    const clean = top.filter((track) => !eraIssues(track, rules).length)
    if (clean.length === 1) target = clean[0]
    else if (
      clean.length > 1 &&
      clean[0].releaseDate &&
      clean[1].releaseDate &&
      clean[0].releaseDate.slice(0, 4) < clean[1].releaseDate.slice(0, 4)
    )
      target = clean[0]
  }
  return {
    source,
    target,
    candidates: [...top, ...rest].slice(0, keep),
    reason: target
      ? undefined
      : candidates.length
        ? 'Choose the correct recording'
        : 'No recording found',
  }
}
export function fingerprint(tracks: Track[]): string {
  return createHash('sha256')
    .update(JSON.stringify(tracks.map((t) => [t.id, t.entryId, t.title, t.artist, t.unavailable])))
    .digest('hex')
}
