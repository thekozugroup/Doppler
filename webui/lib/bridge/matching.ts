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
// Notes that say which pressing a recording is, not which recording.
const STAMP_PHRASES = /\b(album version|single version|original mix)\b/gi
const STAMP_WORDS =
  /\b(remaster(ed)?|mono|stereo|explicit|clean|digital(ly)?|(19|20)\d{2}|\d+(st|nd|rd|th) anniversary)\b/gi
// Words that say nothing once the stamp beside them is gone: "2011 Remaster Version".
const STAMP_FILLER = /\b(version|edition|mix|original|the)\b/gi
const HAS_STAMP =
  /\b(remaster(ed)?|mono|stereo|album version|single version|original mix|explicit|clean)\b/i
const HAS_DASH_STAMP = /\b(remaster(ed)?|album version|single version)\b/i
const CREDIT = /\b(feat\.?|ft\.?|featuring)\b/i
// "(with Justin Bieber)" is a credit. "(with Strings)" is another arrangement.
const WITH_CREDIT = /^\s*with\b/i
const ARRANGEMENT =
  /\b(strings?|orchestra|choir|piano|guitar|band|symphony|philharmonic|quartet|ensemble|horns)\b/i
/**
 * What is left of a version note once its stamp words are taken out. Empty
 * for "2011 Remaster"; "live" for "Remastered Live Version", which is still a
 * different recording from the studio one.
 */
const withoutStamps = (note: string) =>
  note.replace(STAMP_PHRASES, ' ').replace(STAMP_WORDS, ' ').replace(STAMP_FILLER, ' ')
/**
 * A title with the notes that do not change which recording it is removed:
 * featured artists and remaster/edition stamps. "Live", "Remix" and the like
 * stay, so different recordings never compare equal.
 */
export function titleKey(title: string): string {
  const key = normalize(
    title
      .replace(/[([]([^)\]]*)[)\]]/g, (whole, note: string) => {
        if (CREDIT.test(note)) return ' '
        if (WITH_CREDIT.test(note)) return ARRANGEMENT.test(note) ? whole : ' '
        return HAS_STAMP.test(note) ? ` ${withoutStamps(note)} ` : whole
      })
      // A credit outside brackets ends at the next bracket or dash, so the
      // "(Live)" in "Song feat. Guest (Live)" is kept.
      .replace(/\s(feat\.?|ft\.?|featuring)\s.*?(?=\s[-–—]\s|[([]|$)/i, ' ')
      .replace(/\s[-–—]\s([^-–—]*)$/, (whole, note: string) =>
        HAS_DASH_STAMP.test(note) ? ` ${withoutStamps(note)} ` : whole,
      ),
  )
  // A title made only of dropped words or symbols ("Lyrics", "!!!") keeps
  // its own text, so two such titles are not equal just for both being empty.
  return key || title.normalize('NFKD').toLowerCase().replace(/\s+/g, ' ').trim()
}
/** Every credited artist, so "A & B" matches "A" and "A, B". */
export function artistSet(artist: string): string[] {
  return artist
    .replace(/ - Topic$/i, '')
    .split(
      /\s*(?:,|&|\+|·|;|\s\bx\b\s|\bfeat\.?(?=\s)|\bft\.?(?=\s)|\bfeaturing\b|\bwith\b|\band\b)\s*/i,
    )
    .map(normalize)
    .filter(Boolean)
}
// "AC/DC" and "ACDC" are one name.
const compact = (name: string) => name.replace(/\s+/g, '')
/** "Hall" for "Daryl Hall": the short name is the last words of the long one. */
const surnameOf = (short: string, long: string) => long === short || long.endsWith(` ${short}`)
export function sameArtist(a: string, b: string): boolean {
  const left = artistSet(a)
  const right = artistSet(b)
  if (!left.length || !right.length) return false
  if (compact(normalize(a)) === compact(normalize(b))) return true
  const [short, long] = (left.length <= right.length ? [left, right] : [right, left]).map((names) =>
    names.map(compact),
  )
  // Everyone on the shorter credit is on the longer one, and the longer
  // one's lead artist is among them. "Wind" is therefore not "Earth, Wind &
  // Fire", while "A" still matches "A & B".
  if (short.every((name) => long.includes(name)) && short.includes(long[0])) return true
  // A duo credited by surnames: "Hall & Oates" for "Daryl Hall & John Oates".
  return (
    left.length > 1 &&
    left.length === right.length &&
    (left.every((name, index) => surnameOf(name, right[index])) ||
      right.every((name, index) => surnameOf(name, left[index])))
  )
}
export function sameTrack(a: Track, b: Track): boolean {
  if (a.isrc && b.isrc) return a.isrc.toUpperCase() === b.isrc.toUpperCase()
  const key = titleKey(a.title)
  return Boolean(key) && key === titleKey(b.title) && sameArtist(a.artist, b.artist)
}
/** How well `candidate` fits by title, artist and length, whatever its recording code. */
function scoreByName(source: Track, candidate: Track): number {
  const key = titleKey(source.title)
  if (!key || key !== titleKey(candidate.title)) return 0
  if (!sameArtist(source.artist, candidate.artist)) return 0.4
  if (source.duration && candidate.duration && Math.abs(source.duration - candidate.duration) > 8)
    return 0.5
  return 0.95
}
export function scoreMatch(source: Track, candidate: Track): number {
  if (source.isrc && candidate.isrc)
    return source.isrc.toUpperCase() === candidate.isrc.toUpperCase() ? 1 : 0
  return scoreByName(source, candidate)
}
/**
 * How well `candidate` could replace an entry that should be `plain`, the
 * entry's title without its version notes. A replacement is by definition
 * another recording, so a different recording code does not rule it out, and
 * the plain studio title counts as a match for "Song (Live)".
 */
export function scoreReplacement(wanted: Track, plain: string, candidate: Track): number {
  if (wanted.isrc && candidate.isrc && wanted.isrc.toUpperCase() === candidate.isrc.toUpperCase())
    return 1
  return Math.max(
    scoreByName(wanted, candidate),
    scoreByName({ ...wanted, title: plain }, candidate),
  )
}
export function chooseMatch(
  source: Track,
  candidates: Track[],
  rules: Rules = DEFAULT_RULES,
  keep = 8,
  score: (source: Track, candidate: Track) => number = scoreMatch,
): Match {
  const scored = candidates.map((track) => ({
    track,
    score: score(source, track),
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
