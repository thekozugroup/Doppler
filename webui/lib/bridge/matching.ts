import { createHash } from 'node:crypto'
import { eraIssues, rankByEra } from './era.ts'
import { DEFAULT_RULES, type Rules } from './rules.ts'
import type { Match, Track } from './types.ts'

// What an uploader adds to say which kind of video it is: "(Official Lyric
// Video)", "[4K]", "(Audio)", "(Video Oficial)", "(Clip Officiel)",
// "(Lyrics/Testo)". None of it says which recording is playing.
const NOTE_WORD =
  'official|oficial|officiel(?:le)?|offiziell(?:es)?|ufficiale|music|musikvideo|lyrics?|letra|testo|paroles|video(?:clipe?)?|clipe?|audio|visuali[sz]er|hd|hq|4k|mv|explicit|clean'
const NOTE_WORDS = new RegExp(`\\b(${NOTE_WORD})\\b`, 'gi')
const NOTE_BRACKET = new RegExp(`[(\\[]\\s*(?:(?:${NOTE_WORD})\\b[\\s|/-]*)+[)\\]]`, 'gi')
// Words that are a video note only beside one: "(Audio Only)", "(Full
// Audio)", "(Remastered in 4K)", "(Video Musical Oficial)", "(Con Letra)",
// "(Official Animated Video)", "(Vertical Video)", "(Pseudo Video)",
// "[HD Upgrade]". Without a note word they are kept, because "(Full Version)"
// and "(Full Length)" can be another edit of the song. With any other word
// they are kept as well: "(Animated Version)" stays, as "version" may name
// another recording.
const NOTE_COMPANIONS = /\b(only|full|in|con|musical|animated|vertical|pseudo|upgrade)\b/gi
const hasWords = (text: string) => /[\p{L}\p{N}]/u.test(text)
/**
 * Whether `text` holds nothing but video notes. It needs at least one note
 * word: text with no words at all, or with only "full" or "only", does not count.
 */
const onlyNotes = (text: string) => {
  const rest = text.replace(NOTE_WORDS, ' ')
  return rest !== text && !hasWords(rest.replace(NOTE_COMPANIONS, ' '))
}
// A note written after the title with no bracket or dash: "Song Official
// Video", "Song Lyrics". Only at the end, and only after other words, so
// "Lyrics to Go" and a song called "Lyrics" keep the word.
const TRAILING_NOTE =
  /(?<=[\p{L}\p{N}].*?)(?:\s+(?:official\s+(?:music\s+)?(?:lyrics?\s+)?(?:video|audio)|lyrics?))+\s*$/u
// "M/V" is written with its slash only as a video note, wherever it stands.
const MV = /(?<![\p{L}\p{N}])m\/v(?![\p{L}\p{N}])/giu
// "Don't" and "Dont" are one word. An apostrophe that is not inside a word
// ("Rock 'n' Roll", "Believin'") becomes a space like other punctuation.
const INNER_APOSTROPHE = /(?<=\p{L})['’‘`ʼ](?=\p{L})/gu
/** Lower case, no accents, no punctuation. Every word is kept. */
const fold = (value: string) =>
  value
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(INNER_APOSTROPHE, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
/**
 * A title in the form two services can be compared by. Video notes are taken
 * out, so this is for titles only: an artist's name is folded with `fold`,
 * which keeps the "Lyrics" of "Lyrics Born".
 */
export function normalize(value: string): string {
  return fold(
    value
      .normalize('NFKD')
      .replace(/\p{M}/gu, '')
      .toLowerCase()
      // A bracket goes only when every word in it is a video note, so
      // "(Live Video)" keeps its "live".
      .replace(NOTE_BRACKET, ' ')
      .replace(/\bprovided to youtube by[^\n]*/g, '')
      // "The Lyrics" is a title of its own: after an article alone the
      // words are kept.
      .replace(TRAILING_NOTE, (note: string, offset: number, text: string) =>
        /^\s*(?:the|an?)\s*$/.test(text.slice(0, offset)) ? note : '',
      )
      // "Rock & Roll" and "Rock and Roll" are one title.
      .replace(/\s*&\s*/g, ' and '),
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
// "(prod. Guest)" and "(Prod. by Guest)" name who produced the recording.
const PRODUCER = /^\s*(?:prod\b\.?|produced\s+by\b)\s*(?:by\s+)?\S/i
// Words that name another recording.
const VERSION_WORD =
  'live|remix(?:ed|es)?|rmx|rework(?:ed)?|re-?edit|edit|bootleg|mash-?up|unplugged|acoustic|stripped|instrumental|karaoke|cover|demo|version|mix|dub|extended|sessions?|a cappella|acapella|reprise|sped up|slowed|nightcore|orchestral|symphonic'
// A credit ends at a version word only when version words are all that
// follows: "(feat. Guest Remix)" loses the guest and keeps "Remix", and
// "(feat. Guest Extended Mix)" keeps "Extended Mix". A guest whose name holds
// such a word keeps it: "(feat. Mix Master Mike)", "(feat. Live Aid Choir)",
// "(feat. Cover Drive)". "Live at Wembley" also ends a credit, as it names a
// performance.
//
// A name that ENDS in a version word cannot be told from a version note:
// "(feat. DJ Mix)" reads the same as "(feat. Guest Remix)". The word is then
// kept, so the title stays different from the plain one and a person decides.
// Calling two recordings the same by mistake is the worse error. Well-known
// acts with such a name are listed in KNOWN_GUEST and are read as a name.
const VERSION_TAIL = `(?:(?:${VERSION_WORD})(?:\\s+(?:${VERSION_WORD}))*|live\\s+(?:at|in|from|on)\\s[^()\\[\\]]*?)`
// Each entry: the words before the version word, then the version word.
const KNOWN_GUEST = '(?<=\\blittle)\\s+mix\\b'
// The first word after "feat." is always part of the name: "(feat. Live)".
const CREDIT_START = '(?:feat\\.?|ft\\.?|featuring)\\s+\\S+?'
const BRACKET_CREDIT = new RegExp(
  `\\b${CREDIT_START}.*?(?=(?!${KNOWN_GUEST})\\s+${VERSION_TAIL}\\s*$|$)`,
  'i',
)
// Outside brackets the credit also ends at the next bracket or dash, so the
// "(Live)" in "Song feat. Guest (Live)" is kept.
const BARE_END = '\\s[-–—]\\s|[(\\[]|$'
const BARE_CREDIT = new RegExp(
  `\\s${CREDIT_START}.*?(?=(?!${KNOWN_GUEST})\\s+${VERSION_TAIL}\\s*(?:${BARE_END})|${BARE_END})`,
  'i',
)
// "(with Justin Bieber)" is a credit. "(with Strings)" is another arrangement.
// "(w/ Guest)" is the same credit in short. "w/o" and "w/out" are "without",
// which is part of the title: "Song w/o You".
const WITH = '(?:with\\b|w\\/(?!o(?:ut)?\\b))'
const WITH_CREDIT = new RegExp(`^\\s*${WITH}`, 'i')
// What follows "with" is not a guest when it starts with one of these words.
// "Stay (With Me)" and "Alone (With You)" are other songs than "Stay" and
// "Alone", and "(With Intro)" is another cut of the recording.
const WITH_PHRASE = new RegExp(
  `^\\s*${WITH}\\s*(?:me|you|u|ya|us|him|her|them|it|some(?:body|one)|every(?:body|one)|any(?:body|one)|nobody|no\\s+one|my|your|his|our|their|an?|love|intro|outro|interlude|prelude|skit|coda|commentary|narration|dialogue|vocals?)\\b`,
  'i',
)
// "Band of Horses" and "Band of Skulls" are guests, so "band" before "of"
// does not count.
const ARRANGEMENT =
  /\b(strings?|orchestra|choir|piano|guitar|band(?!\s+of\b)|symphony|philharmonic|quartet|ensemble|horns)\b/i
// "Song w/ Guest", outside brackets. Up to the next bracket or dash.
const BARE_WITH = new RegExp(`\\s(w\\/(?!o(?:ut)?\\b)\\s*(\\S.*?))(?=${BARE_END})`, 'i')
const HAS_VERSION = new RegExp(`\\b(?:${VERSION_WORD})\\b`, 'i')
// The version note at the end of a "(with …)" or "(prod. …)" bracket, by the
// rule BRACKET_CREDIT uses for "feat.": the first word after the lead is
// always a name, and version words count only when nothing follows them.
const CREDIT_TAIL = new RegExp(
  `^\\s*(?:${WITH}|prod\\b\\.?(?!\\.)|produced\\s+by\\b)\\s*(?:by\\s+)?\\S+?.*?(?!${KNOWN_GUEST})\\s+(${VERSION_TAIL})\\s*$`,
  'i',
)
const AFTER_DASH = /\s[-–—]\s*(\S.*)$/
/**
 * The part of a "(with …)" or "(prod. …)" bracket that says which recording
 * it is: "Remix" for "with Guest Remix", "Live" for "Prod. X - Live". After a
 * dash any text with a version word is kept whole. Empty when the bracket
 * holds the credit alone.
 */
const versionTail = (inside: string) => {
  const dashed = AFTER_DASH.exec(inside)?.[1]
  if (dashed && HAS_VERSION.test(dashed)) return dashed
  return CREDIT_TAIL.exec(inside)?.[1] ?? ''
}
const KNOWN_GUESTS = new RegExp(KNOWN_GUEST, 'gi')
/**
 * What is left of a version note once its stamp words are taken out. Empty
 * for "2011 Remaster"; "live" for "Remastered Live Version", which is still a
 * different recording from the studio one.
 */
const withoutStamps = (note: string) => {
  const rest = note.replace(STAMP_PHRASES, ' ').replace(STAMP_WORDS, ' ').replace(STAMP_FILLER, ' ')
  // "Remastered in 4K" and "Remastered in 2011" leave nothing that names a recording.
  return onlyNotes(rest) || !hasWords(rest.replace(/\bin\b/gi, ' ')) ? '' : rest
}
/**
 * A title with the notes that do not change which recording it is removed:
 * featured artists and remaster/edition stamps. "Live", "Remix" and the like
 * stay, so different recordings never compare equal.
 */
export function titleKey(title: string): string {
  const key = normalize(
    title
      // Accents go first, so "(Vídeo Oficial)" is read like "(Video Oficial)".
      .normalize('NFKD')
      .replace(/\p{M}/gu, '')
      .replace(MV, ' ')
      .replace(/[([]([^)\]]*)[)\]]/g, (whole, inside: string) => {
        // Only the credit is taken out of a bracket. What stands beside it,
        // as in "(Live feat. Guest)", still says which recording this is.
        // A version note beside a producer or a "with" credit is kept too:
        // "(Prod. X Remix)" and "(with Guest - Live)" are not the plain song.
        const produced = PRODUCER.test(inside)
        let credited = produced || CREDIT.test(inside)
        let note = produced
          ? versionTail(inside)
          : credited
            ? inside.replace(BRACKET_CREDIT, ' ')
            : inside
        if (credited && !note.trim()) return ' '
        if (WITH_CREDIT.test(note)) {
          if (ARRANGEMENT.test(note) || WITH_PHRASE.test(note)) return whole
          const tail = versionTail(note)
          // "with" also introduces things that are not names ("with Live
          // Drums", "with Extended Outro"), so a version word that is not at
          // the end keeps the whole bracket: "(with Mix Master Mike)" stays
          // different from the plain title and a person decides.
          if (!tail) return HAS_VERSION.test(note.replace(KNOWN_GUESTS, ' ')) ? whole : ' '
          note = tail
          credited = true
        }
        if (HAS_STAMP.test(note)) return ` ${withoutStamps(note)} `
        if (onlyNotes(note)) return ' '
        return credited ? ` (${note}) ` : whole
      })
      .replace(BARE_CREDIT, ' ')
      // "w/ Strings" is an arrangement and "w/ Guest Remix" may be a remix:
      // both are kept, so the title stays different from the plain one.
      .replace(BARE_WITH, (whole, credit: string, guest: string) =>
        ARRANGEMENT.test(guest) || HAS_VERSION.test(guest) || WITH_PHRASE.test(credit)
          ? whole
          : ' ',
      )
      // Every part after a dash is looked at, so the stamp in
      // "Song - Remastered 2011 - Live" goes and "Live" stays.
      .split(/\s[-–—]\s/)
      .map((part, index) => {
        if (!index) return part
        if (HAS_DASH_STAMP.test(part)) return withoutStamps(part)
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
/**
 * The credit as the artist would write it: no channel suffix, and "P!nk",
 * "Ke$ha", "Ty Dolla $ign" and "Joey Bada$$" spelled out.
 */
const credit = (artist: string) =>
  artist
    .trim()
    .replace(CHANNEL_SUFFIX, '')
    .replace(/(?<=\p{L})!(?=\p{L})/gu, 'i')
    // A "$" that touches a letter, or follows another such "$", stands for an "s".
    .replace(/\$(?=\p{L})|(?<=[\p{L}$])\$/gu, 's')
/** Every credited artist, so "A & B" matches "A" and "A, B". "The Beatles" is listed as "beatles". */
export function artistSet(artist: string): string[] {
  return (
    credit(artist)
      .split(
        // "with" and "and" separate two names only when a name stands on both
        // sides: "With Confidence" and "And One" are each one name.
        /\s*(?:,|&|\+|·|;|\s\bx\b\s|\bfeat\.?(?=\s)|\bft\.?(?=\s)|\bfeaturing\b|(?<=\S\s+)(?:with|and)\b(?=\s+\S))\s*/i,
      )
      // "The The" keeps its name: without it the band would be "The".
      .map((name) => fold(name).replace(/^the\s+(?=\S)(?!the$)/, ''))
      .filter(Boolean)
  )
}
// "AC/DC" and "ACDC" are one name.
const compact = (name: string) => name.replace(/\s+/g, '')
/**
 * The whole credit as one word, without "the" and an "and" between names. A band whose name
 * holds a comma or an ampersand is split into parts by `artistSet`, and this
 * is what still makes "Earth, Wind & Fire" equal "Earth Wind and Fire".
 */
const wholeCredit = (artist: string) => {
  const all = fold(credit(artist)).split(' ')
  const words = all
    .filter((word) => word !== 'the')
    // "and" joins two names only when a word stands on both sides: "And One"
    // is not "One".
    .filter((word, index, words) => word !== 'and' || index === 0 || index === words.length - 1)
  // A name made only of "the" ("The The") is compared as written.
  return (words.length ? words : all).join('')
}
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
