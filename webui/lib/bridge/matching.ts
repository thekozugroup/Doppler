import { createHash } from 'node:crypto'
import { eraIssues, rankByEra } from './era.ts'
import { DEFAULT_RULES, type Rules } from './rules.ts'
import type { Match, Track } from './types.ts'

// What an uploader adds to say which kind of video it is: "(Official Lyric
// Video)", "[4K]", "(Audio)". None of it says which recording is playing.
const NOTE_WORD = 'official|music|lyrics?|video|audio|visuali[sz]er|hd|hq|4k|mv|explicit|clean'
const NOTE_WORDS = new RegExp(`\\b(${NOTE_WORD})\\b`, 'gi')
const NOTE_BRACKET = new RegExp(`[(\\[]\\s*(?:(?:${NOTE_WORD})\\b[\\s|/-]*)+[)\\]]`, 'gi')
/** Whether `text` holds nothing but video notes. Text with no words at all does not count. */
const onlyNotes = (text: string) =>
  /[\p{L}\p{N}]/u.test(text) && !/[\p{L}\p{N}]/u.test(text.replace(NOTE_WORDS, ' '))
export function normalize(value: string): string {
  return (
    value
      .normalize('NFKD')
      .replace(/\p{M}/gu, '')
      .toLowerCase()
      // A bracket goes only when every word in it is a video note, so
      // "(Live Video)" keeps its "live".
      .replace(NOTE_BRACKET, ' ')
      .replace(
        /\b(official\s*(music\s*)?(video|audio)|lyrics?|provided to youtube by[^\n]*)\b/g,
        '',
      )
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .trim()
  )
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
// After a dash these words are a stamp only when nothing else follows the
// dash: "Song - Mono" is a pressing, "Artist - Stereo Hearts" is a song name.
const DASH_PRESSING = /\b(mono|stereo|version|mix)\b/gi
const pressingOnly = (part: string) =>
  /\b(mono|stereo)\b/i.test(part) &&
  !/[\p{L}\p{N}]/u.test(part.replace(DASH_PRESSING, ' ').replace(NOTE_WORDS, ' '))
const CREDIT = /\b(feat\.?|ft\.?|featuring)\b/i
// Words that name another recording. A credit ends where one of them begins,
// so "(feat. Guest Remix)" loses the guest and keeps "Remix".
const VERSION_WORD =
  'live|remix(?:ed|es)?|rmx|rework(?:ed)?|re-?edit|edit|bootleg|mash-?up|unplugged|acoustic|stripped|instrumental|karaoke|cover|demo|version|mix|dub|extended|sessions?|a cappella|acapella|reprise|sped up|slowed|nightcore|orchestral|symphonic'
const BRACKET_CREDIT = new RegExp(
  `\\b(?:feat|ft|featuring)\\b.*?(?=\\s+(?:${VERSION_WORD})\\b|$)`,
  'i',
)
// Outside brackets the credit also ends at the next bracket or dash, so the
// "(Live)" in "Song feat. Guest (Live)" is kept.
const BARE_CREDIT = new RegExp(
  `\\s(?:feat\\.?|ft\\.?|featuring)\\s.*?(?=\\s+(?:${VERSION_WORD})\\b|\\s[-–—]\\s|[(\\[]|$)`,
  'i',
)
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
      .replace(/[([]([^)\]]*)[)\]]/g, (whole, inside: string) => {
        // Only the credit is taken out of a bracket. What stands beside it,
        // as in "(Live feat. Guest)", still says which recording this is.
        const credited = CREDIT.test(inside)
        const note = credited ? inside.replace(BRACKET_CREDIT, ' ') : inside
        if (credited && !note.trim()) return ' '
        if (WITH_CREDIT.test(note)) return ARRANGEMENT.test(note) ? whole : ' '
        if (HAS_STAMP.test(note)) {
          const rest = withoutStamps(note)
          return onlyNotes(rest) ? ' ' : ` ${rest} `
        }
        if (onlyNotes(note)) return ' '
        return credited ? ` (${note}) ` : whole
      })
      .replace(BARE_CREDIT, ' ')
      // Every part after a dash is looked at, so the stamp in
      // "Song - Remastered 2011 - Live" goes and "Live" stays.
      .split(/\s[-–—]\s/)
      .map((part, index) => {
        if (!index) return part
        if (HAS_DASH_STAMP.test(part)) {
          const rest = withoutStamps(part)
          return onlyNotes(rest) ? '' : rest
        }
        return onlyNotes(part) || pressingOnly(part) ? '' : part
      })
      .join(' - '),
  )
  // A title made only of dropped words or symbols ("Lyrics", "!!!") keeps
  // its own text, so two such titles are not equal just for both being empty.
  return key || title.normalize('NFKD').toLowerCase().replace(/\s+/g, ' ').trim()
}
// A channel name is the artist's name with the service's own suffix.
const CHANNEL_SUFFIX = /(?<=\S)(\s+-\s+Topic|\s+Official|\s*VEVO)$/i
/** The credit as the artist would write it: no channel suffix, "P!nk" and "Ke$ha" spelled out. */
const credit = (artist: string) =>
  artist
    .trim()
    .replace(CHANNEL_SUFFIX, '')
    .replace(/(?<=\p{L})!(?=\p{L})/gu, 'i')
    .replace(/(?<=\p{L})\$(?=\p{L})/gu, 's')
/** Every credited artist, so "A & B" matches "A" and "A, B". "The Beatles" is listed as "beatles". */
export function artistSet(artist: string): string[] {
  return credit(artist)
    .split(
      /\s*(?:,|&|\+|·|;|\s\bx\b\s|\bfeat\.?(?=\s)|\bft\.?(?=\s)|\bfeaturing\b|\bwith\b|\band\b)\s*/i,
    )
    .map((name) => normalize(name).replace(/^the\s+(?=\S)/, ''))
    .filter(Boolean)
}
// "AC/DC" and "ACDC" are one name.
const compact = (name: string) => name.replace(/\s+/g, '')
/**
 * The whole credit as one word, without "the" and "and". A band whose name
 * holds a comma or an ampersand is split into parts by `artistSet`, and this
 * is what still makes "Earth, Wind & Fire" equal "Earth Wind and Fire".
 */
const wholeCredit = (artist: string) =>
  normalize(credit(artist))
    .split(' ')
    .filter((word) => word !== 'the' && word !== 'and')
    .join('')
// A name made only of symbols ("!!!") normalises to nothing, so the text
// itself is compared first.
const rawCredit = (artist: string) => artist.normalize('NFKD').toLowerCase().replace(/\s+/g, '')
/** "Hall" for "Daryl Hall": the short name is the last words of the long one. */
const surnameOf = (short: string, long: string) => long === short || long.endsWith(` ${short}`)
export function sameArtist(a: string, b: string): boolean {
  if (rawCredit(a) && rawCredit(a) === rawCredit(b)) return true
  const left = artistSet(a)
  const right = artistSet(b)
  if (!left.length || !right.length) return false
  if (wholeCredit(a) === wholeCredit(b)) return true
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
/**
 * Whether the two credits name the same artist, or share one full credited
 * name while the lengths do not disagree. Only for two tracks whose titles
 * are already equal: one service often lists a single artist of a joint
 * release ("Kanye West" for "JAY-Z & Kanye West"). A shared name alone is not
 * enough to call two artists the same, which is why `sameArtist` stays strict.
 */
function sameCredit(a: Track, b: Track): boolean {
  if (sameArtist(a.artist, b.artist)) return true
  // A shared name is weak evidence ("Wind" is in "Earth, Wind & Fire"), so it
  // counts only when both lengths are known and agree.
  if (!a.duration || !b.duration || Math.abs(a.duration - b.duration) > 8) return false
  const right = artistSet(b.artist).map(compact)
  return artistSet(a.artist)
    .map(compact)
    .some((name) => right.includes(name))
}
export function sameTrack(a: Track, b: Track): boolean {
  if (a.isrc && b.isrc) return a.isrc.toUpperCase() === b.isrc.toUpperCase()
  const key = titleKey(a.title)
  return Boolean(key) && key === titleKey(b.title) && sameCredit(a, b)
}
/** How well `candidate` fits by title, artist and length, whatever its recording code. */
function scoreByName(source: Track, candidate: Track): number {
  const key = titleKey(source.title)
  if (!key || key !== titleKey(candidate.title)) return 0
  if (!sameCredit(source, candidate)) return 0.4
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
