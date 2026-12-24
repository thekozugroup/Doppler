import { createHash } from 'node:crypto'
import { eraIssues, LIVE_ABROAD, rankByEra } from './era.ts'
import { DEFAULT_RULES, type Rules } from './rules.ts'
import { SEVERAL_FIT, type Match, type Track } from './types.ts'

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
const MUSIC_ONLY = /\bmusic\s+only\b/i
const hasWords = (text: string) => /[\p{L}\p{N}]/u.test(text)
/**
 * Whether `text` holds nothing but video notes. It needs at least one note
 * word: text with no words at all, or with only "full" or "only", does not count.
 */
const onlyNotes = (text: string) => {
  // "(Audio Only)" is a video note. "(Music Only)" says the vocals are gone,
  // which is another recording.
  if (MUSIC_ONLY.test(text)) return false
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
// 【Official Video】, 「Live」 and the like are brackets. The full-width forms
// （ ） ［ ］ become ( ) [ ] when accents are taken out (NFKD).
const asciiBrackets = (text: string) =>
  text.replace(/[【〔「『〖]/g, '(').replace(/[】〕」』〗]/g, ')')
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
    asciiBrackets(value.normalize('NFKD'))
      .replace(/\p{M}/gu, '')
      .toLowerCase()
      // A bracket goes only when every word in it is a video note, so
      // "(Live Video)" keeps its "live".
      .replace(NOTE_BRACKET, ' ')
      .replace(/\bprovided to youtube by[^\n]*/g, '')
      // "The Lyrics" is a title of its own: after an article alone the
      // words are kept. "No Lyrics" and "Song - No Lyrics" keep them too:
      // "no" changes what the word says.
      .replace(TRAILING_NOTE, (note: string, offset: number, text: string) =>
        /^\s*(?:the|an?)\s*$|\b(?:no|without)\s*$/.test(text.slice(0, offset)) ? note : '',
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
// Words that name another recording. "Pt.", "Part" and "Take" count only with
// their number ("Pt. 2", "Part II", "Take 2"), so a name such as "Arvo Pärt"
// is not read as one.
export const VERSION_WORD = `${LIVE_ABROAD}|live|remix(?:ed|es)?|rmx|rework(?:ed)?|re-?edit|edit|bootleg|mash-?up|unplugged|acoustic|stripped|instrumental|karaoke|cover|demo|version|ver|mix|dub|extended|sessions?|a cappella|acapella|reprise|sped up|slowed|nightcore|orchestral|symphonic|reimagined|redux|flip|vip|re-?record(?:ed|ing)|(?:pt\\.?|part|take)(?:\\s*\\d+|\\s*(?<=[.\\s])[ivx]+)|bass boosted|boosted|8d(?:\\s+audio)?|reverb|interlude|piano|alternate`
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
// What an uploader adds can follow: "(feat. Guest Live 1999)", "(feat. Guest
// Live, '99)", "(feat. Guest Live HD Remastered)", "(feat. Guest Remix 2)",
// "(feat. Guest Remix by Someone)". After a live note in another language anything can.
const YEAR = `(?:19|20)\\d{2}|['’]\\d{2}`
// Where a recording was made: "Live at …", "Acoustic @ …". The words of other
// languages count only right after "live": "Live en …", "Live à …" (accents are
// gone by then).
const PLACE = '(?:\\s+(?:at|in|from)\\s|\\s*@)'
const LIVE_AT = `live(?:${PLACE}|\\s+(?:on|en|em|a|au|aux|sur|dans|nel|dal)\\s)`
/**
 * One word of `words`, read in one way only. A pattern can otherwise split
 * "8d audio" as one word or as two, and a list of thirty such words then takes
 * minutes to give up on. The backreference makes the first reading final.
 */
const once = (name: string, words: string) => `(?=(?<${name}>(?:${words})(?!\\w)[.!]?))\\k<${name}>`
const NOTE_LIST = `(?:[\\s,:+&/–—-]+${once('next', `${VERSION_WORD}|${YEAR}|\\d{1,2}|${NOTE_WORD}|performance|record(?:ing|ed)|tour|remaster(?:ed)?`)})*`
const REST = '[^()\\[\\]]*?'
const VERSION_TAIL = `(?:${once('first', VERSION_WORD)}${NOTE_LIST}(?:(?:${PLACE}|\\s+by\\s)${REST})?|covered\\s+by\\s${REST}|${LIVE_AT}${REST}|(?:${LIVE_ABROAD})\\s${REST})`
// Well-known acts whose name ends in a version word. KNOWN_GUEST is the same
// list in the form the credit patterns need: it matches where the version
// word would start.
const KNOWN_NAMES = ['little mix', 'lil flip', 'take 6']
const KNOWN_GUEST = '(?:(?<=\\blittle)\\s+mix\\b|(?<=\\blil)\\s+flip\\b|\\s+take\\s+6\\b)'
// The first word after "feat." is always part of the name: "(feat. Live)".
const CREDIT_START = '(?:feat\\.?|ft\\.?|featuring)\\s+\\S+?'
const BRACKET_CREDIT = new RegExp(
  `\\b${CREDIT_START}.*?(?=(?!${KNOWN_GUEST})(?:\\s+|\\s*/\\s*)${VERSION_TAIL}\\s*$|$)`,
  'i',
)
// Outside brackets the credit also ends at the next bracket or dash, so the
// "(Live)" in "Song feat. Guest (Live)" is kept.
const BARE_END = '\\s[-–—]\\s|[(\\[]|$'
const BARE_CREDIT = new RegExp(
  `\\s${CREDIT_START}.*?(?=(?!${KNOWN_GUEST})(?:\\s+|\\s*/\\s*)${VERSION_TAIL}\\s*(?:${BARE_END})|${BARE_END})`,
  'i',
)
// "(with Justin Bieber)" may be a credit. "(w/ Guest)" is the same in short.
// "w/o" and "w/out" are "without", which is part of the title: "Song w/o You".
const WITH = '(?:with\\b|w\\/(?!o(?:ut)?\\b))'
const WITH_CREDIT = new RegExp(`^\\s*${WITH}`, 'i')
// What follows "with" is never a guest when it starts with one of these
// words, whoever the artists are. "Stay (With Me)" and "Alone (With You)" are
// other songs than "Stay" and "Alone", and "(With Intro)" is another cut.
// "a" and "an" are not listed: "(With A Smile)" is kept because no artist is
// called "A Smile", and "(with A Great Big World)" is a credit when the
// artist field names them.
const WITH_PHRASE = new RegExp(
  `^\\s*${WITH}\\s*(?:me|you|u|ya|us|him|her|them|it|myself|yourself|friends|some(?:body|one)|every(?:body|one)|any(?:body|one)|nobody|no\\s+one|my|your|his|our|their|love|intro|outro|interlude|prelude|skit|coda|commentary|narration|dialogue|vocals?)\\b`,
  'i',
)
// "(with Strings)" is another arrangement. "Band of Horses" and "Band of
// Skulls" are guests, so "band" before "of" does not count.
const ARRANGEMENT =
  /\b(strings?|orchestra|choir|piano|guitar|band(?!\s+of\b)|symphony|philharmonic|quartet|ensemble|horns)\b/i
// "Song w/ Guest", outside brackets. Up to the next bracket or dash.
const BARE_WITH = new RegExp(`\\s(w\\/(?!o(?:ut)?\\b)\\s*\\S.*?)(?=${BARE_END})`, 'i')
const HAS_VERSION = new RegExp(`\\b(?:${VERSION_WORD})(?![\\p{L}\\p{N}])`, 'iu')
// The version note at the end of a "(with …)" or "(prod. …)" bracket, by the
// rule BRACKET_CREDIT uses for "feat.": the first word after the lead is
// always a name, and version words count only when nothing follows them.
const CREDIT_TAIL = new RegExp(
  `^\\s*(?:${WITH}|prod\\b\\.?(?!\\.)|produced\\s+by\\b)\\s*(?:by\\s+)?\\S+?.*?(?!${KNOWN_GUEST})\\s+(${VERSION_TAIL})\\s*$`,
  'i',
)
// A dash with a space before it, inside a credit bracket. What follows it is
// never part of the name.
const AFTER_DASH = /\s[-–—]\s*(\S.*)$/
/**
 * The part of a "(prod. …)" bracket that says which recording it is: "Remix"
 * for "Prod. X Remix", "Live" for "Prod. X - Live". Text after a dash is
 * always kept. Empty when the bracket holds the credit alone.
 */
const versionTail = (inside: string) => {
  const dashed = AFTER_DASH.exec(inside)
  const name = dashed ? inside.slice(0, dashed.index) : inside
  return [CREDIT_TAIL.exec(name)?.[1], dashed?.[1]].filter(Boolean).join(' - ')
}
/**
 * A bracket with "feat." in it, without the credit. After a dash that follows
 * the credit everything is kept: "(feat. Guest - Reimagined)" gives
 * "Reimagined", whatever the word is.
 */
const withoutCredit = (inside: string) => {
  const at = inside.search(CREDIT)
  const dashed = AFTER_DASH.exec(inside.slice(at))
  if (!dashed) return inside.replace(BRACKET_CREDIT, ' ')
  // "(feat. Guest Live - Remastered)" says "Live" before its dash.
  return `${inside.slice(0, at + dashed.index).replace(BRACKET_CREDIT, ' ')} ${dashed[1]}`
}
const WITH_LEAD = new RegExp(`^\\s*${WITH}\\s*`, 'i')
/**
 * Reads "with X" as a credit. "With" starts song subtitles as often as it
 * names a guest ("Higher (With Arms Wide Open)"), and no word list can tell
 * the two apart. X is a guest only when it is confirmed: every name in X is
 * in `artists` (the artist fields of the tracks being compared) or is a
 * well-known act from KNOWN_NAMES.
 *
 * Returns the version note that stands beside the confirmed credit ("Remix"
 * for "with Guest Remix", "Live" for "with Guest - Live"; empty for the
 * credit alone), or `undefined` when X is not confirmed. The caller then
 * keeps the text in the title.
 */
function withCredit(text: string, artists: readonly string[]): string | undefined {
  const confirmed = (names: string) => {
    const set = artistSet(names)
    return (
      set.length > 0 &&
      set.every((name) => artists.includes(compact(name)) || KNOWN_NAMES.includes(name))
    )
  }
  const body = text.replace(WITH_LEAD, '')
  const dashed = /^(.*?)\s[-–—]\s*(\S.*)$/.exec(body)
  if (dashed) return confirmed(dashed[1]) ? dashed[2] : undefined
  // The whole text first, so an artist called "DJ Mix" is a name when the
  // track lists them.
  if (confirmed(body)) return ''
  const tail = CREDIT_TAIL.exec(text)?.[1]
  if (tail && confirmed(body.slice(0, body.length - tail.length))) return tail
  return undefined
}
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
/** What one bracket becomes. `inside` holds no other bracket. */
function bracketNote(whole: string, inside: string, artists: readonly string[]): string {
  // Only the credit is taken out of a bracket. What stands beside it, as in
  // "(Live feat. Guest)", still says which recording this is. A version note
  // beside a producer or a "with" credit is kept too: "(Prod. X Remix)" and
  // "(with Guest - Live)" are not the plain song.
  const produced = PRODUCER.test(inside)
  let credited = produced || CREDIT.test(inside)
  let note = produced ? versionTail(inside) : credited ? withoutCredit(inside) : inside
  if (credited && !note.trim()) return ' '
  if (WITH_CREDIT.test(note)) {
    if (ARRANGEMENT.test(note) || WITH_PHRASE.test(note)) return whole
    // "(with Lyrics)" is a video note.
    if (onlyNotes(note.replace(WITH_LEAD, ''))) return ' '
    const tail = withCredit(note, artists)
    // Not confirmed as a guest: the bracket stays, the title stays different
    // from the plain one and a person decides.
    if (tail === undefined) return whole
    if (!tail.trim()) return ' '
    note = tail
    credited = true
  }
  if (HAS_STAMP.test(note)) return ` ${withoutStamps(note)} `
  if (onlyNotes(note)) return ' '
  return credited ? ` (${note}) ` : whole
}
// Stand in for the brackets of a note that is already worked out, so it is
// not read a second time.
const OPEN = '\uE000'
const CLOSE = '\uE001'
const INNERMOST = /[([]([^()[\]]*)[)\]]/
/** How many brackets are still open at the end of `text`. */
const openBrackets = (text: string) => {
  let depth = 0
  for (const char of text) {
    if (char === '(' || char === '[') depth++
    else if ((char === ')' || char === ']') && depth) depth--
  }
  return depth
}
/** Where the bracket that is open at the start of `text` closes, or the end. */
const closingAt = (text: string) => {
  let depth = 0
  for (let at = 0; at < text.length; at++) {
    const char = text[at]
    if (char === '(' || char === '[') depth++
    else if (char === ')' || char === ']') {
      if (!depth) return at + 1
      depth--
    }
  }
  return text.length
}
/**
 * Works out every bracket, the innermost first. A note that is kept from a
 * bracket inside another one is moved behind the outer bracket, so
 * "Song (feat. A (Live))" becomes "Song (Live)" and the credit around it can
 * still be taken out.
 */
function resolveBrackets(title: string, artists: readonly string[]): string {
  let text = title
  for (let found = INNERMOST.exec(text); found; found = INNERMOST.exec(text)) {
    const before = text.slice(0, found.index)
    const after = text.slice(found.index + found[0].length)
    const note = bracketNote(found[0], found[1], artists)
      .replace(/[([]/g, OPEN)
      .replace(/[)\]]/g, CLOSE)
    if (openBrackets(before)) {
      const end = closingAt(after)
      text = `${before} ${after.slice(0, end)} ${note} ${after.slice(end)}`
    } else text = before + note + after
  }
  return (
    text
      // A bracket that never closes ("Song (feat. Gue") is read as plain text.
      .replace(/[([]/g, ' ')
      .replaceAll(OPEN, '(')
      .replaceAll(CLOSE, ')')
  )
}
// "Pt. 2", "Part II" and "Part Two" are one way of numbering. Only with a
// number: "Part of Me" and "Party" are left alone.
//
// A number written in letters is read as one only where nothing else can be
// meant:
// - a dot or a space stands before it, so "PTX" and "Parti" are words;
// - and either the title, or its part, ends there ("Song, Pt. II", "Song
//   (Part One)", "Part Three: The End"), or "Pt." opens a subtitle, after a
//   comma, a colon, a dash or a bracket ("Song, Pt. I Live").
// "Part I Believe", "The Part I Play" and "My Part One Love" are sentences,
// and stay as written. A number in digits is always a number.
const ROMAN = 'i ii iii iv v vi vii viii ix x xi xii xiii xiv xv xvi xvii xviii xix xx'.split(' ')
const NUMBER_WORDS = 'one two three four five six seven eight nine ten'.split(' ')
const SPELLED = `${[...ROMAN].reverse().join('|')}|${NUMBER_WORDS.join('|')}`
const PART_ENDS = '(?=\\s*$|\\s*[,:;.!?()\\[\\]]|\\s+[-–—/]\\s)'
const PART = new RegExp(
  `(?<![\\p{L}\\p{N}])(?:pt\\.?|part)(?:\\s*(\\d+)|(?:(?<=\\.)\\s*|\\s+)(${SPELLED}))(?![\\p{L}\\p{N}])`,
  'giu',
)
const SUBTITLE_START = /[,:(\[–—-]\s*$/
const partNumbers = (title: string) =>
  title.replace(PART, (whole, digits: string | undefined, spelled: string | undefined, at) => {
    if (digits) return `part ${Number(digits)}`
    const word = (spelled || '').toLowerCase()
    const value = ROMAN.indexOf(word) + 1 || NUMBER_WORDS.indexOf(word) + 1
    const rest = title.slice(at + whole.length)
    const certain =
      new RegExp(`^${PART_ENDS}`, 'u').test(rest) || SUBTITLE_START.test(title.slice(0, at))
    return value && certain ? `part ${value}` : whole
  })
/**
 * Signs that say which song it is and would otherwise go with the
 * punctuation: the sharp and flat of a key ("Nocturne in C# Minor" is not
 * "Nocturne in C Minor"), and a plus that ends a word ("A+" is not "A").
 */
const spellSigns = (title: string) =>
  title
    .replace(/(?<![\p{L}\p{N}])([a-g])\s?[#♯](?![\p{L}\p{N}#♯])/giu, '$1 sharp ')
    .replace(/(?<![\p{L}\p{N}])([a-g])\s?♭(?![\p{L}\p{N}])/giu, '$1 flat ')
    // Every plus of a run is said: "C++" is not "C+" and not "C".
    .replace(/(?<=[\p{L}\p{N}])\++(?![\p{L}\p{N}+])/gu, (run) => ' plus'.repeat(run.length) + ' ')
// "w/" where it stands for "with", and not for "without" ("w/o", "w/out").
const SHORT_WITH = /(?<![\p{L}\p{N}])w\/(?!o(?:ut)?\b)\s*/giu
// The name behind every credit of a title: "feat. X" anywhere, "(with X)" at
// the start of a bracket and "w/ X". Up to the next bracket or dash.
const TITLE_CREDIT =
  /(?:\b(?:feat\.?|ft\.?|featuring)\s+|[([]\s*with\s+|(?<![\p{L}\p{N}])w\/(?!o(?:ut)?\b)\s*)([^()[\]]+?)(?=\s[-–—]\s|[()[\]]|$)/giu
const TRAILING_VERSION = new RegExp(`\\s+${VERSION_TAIL}\\s*$`, 'i')
/**
 * The guests a title names in its credits, each as one word. A guest that
 * both titles of a comparison name is a guest: "Unholy (with Kim Petras)" and
 * "Unholy (feat. Kim Petras)" are one song. Each title is therefore read
 * with the names from the OTHER one, never with its own, so "Song (with
 * Guest)" alone stays different from "Song".
 */
export function titleGuests(title: string): string[] {
  const text = asciiBrackets(title.normalize('NFKD')).replace(/\p{M}/gu, '')
  return [...text.matchAll(TITLE_CREDIT)].flatMap((found) =>
    // With and without a version note at the end: "feat. Guest Remix" names
    // "Guest", unless the act is called "Guest Remix".
    creditNames(found[1], found[1].replace(TRAILING_VERSION, '')),
  )
}
/** The names of `artistSet`, each as one word, for `titleKey`. */
function creditNames(...artists: string[]): string[] {
  return artists.flatMap(artistSet).map(compact)
}
/** A title in plain letters: no accents, one kind of bracket, signs and part numbers spelled out. */
const plainLetters = (title: string) =>
  spellSigns(
    // Accents go first, so "(Vídeo Oficial)" is read like "(Video Oficial)".
    partNumbers(asciiBrackets(title.normalize('NFKD')).replace(/\p{M}/gu, '').replace(MV, ' ')),
  )
/**
 * A title with the notes that do not change which recording it is removed:
 * featured artists and remaster/edition stamps. "Live", "Remix" and the like
 * stay, so different recordings never compare equal.
 *
 * `artists` are the names credited on the tracks being compared, each folded
 * to one word (see `creditNames`). "(with X)" and "w/ X" are taken out only
 * when X is among them or is a well-known act. Without `artists` such a
 * bracket always stays in the key.
 */
export function titleKey(title: string, artists: readonly string[] = []): string {
  const key = normalize(
    resolveBrackets(plainLetters(title), artists)
      .replace(BARE_CREDIT, ' ')
      // "w/ Strings" is an arrangement, and "w/ Guest" is a credit only when
      // the guest is confirmed. Otherwise the words are kept, so the title
      // stays different from the plain one.
      .replace(BARE_WITH, (whole, credit: string) => {
        if (ARRANGEMENT.test(credit) || WITH_PHRASE.test(credit)) return whole
        if (onlyNotes(credit.replace(WITH_LEAD, ''))) return ' '
        const tail = withCredit(credit, artists)
        return tail === undefined ? whole : ` ${tail} `
      })
      // A credit that was kept reads the same in short and in full.
      .replace(SHORT_WITH, 'with ')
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
const FROM_FILM =
  /^from\s+(?:["“”'‘’«]|the\s+(?:original\s+)?(?:motion\s+picture|film|movie|soundtrack|series|musical)\b)/i
// "En Vivo en Madrid", "Ao Vivo do Rio", "Dal Vivo all'Arena di Verona", "En
// Vivo 2019". Not "Ao Vivo e a Cores", which is the name of a song.
const LIVE_ABROAD_IN = new RegExp(
  `^(?:${LIVE_ABROAD})\\s+(?:(?:en|em|n[oa]s?|a|ai|al|all[aoe]|agli|aux?|d[aoei]s?|del|della|dal|dalla|desde|du|dans|sur|nel|nella|from|at|in)\\s+\\S|(?:all|nell|dall|dell|a|d|l)['’]\\S)`,
  'i',
)
// "Live à Paris" is a note and "Live a Little" is a song. So "a" counts only
// with its accent, which is read before the accents are taken off.
const LIVE_AT_NOTE = new RegExp(
  `^(?!live\\s+a\\s)(?:${LIVE_AT}|live${NOTE_LIST}${PLACE})\\s*\\S`,
  'i',
)
const LIVE_A_NOTE = /^\s*live\s+à\s+\S/i
const NOTE_QUALIFIER =
  /\b(radio|single|album|club|original|bonus|track|performance|record(?:ing|ed)|tour)\b/gi
const NOTE_YEAR = new RegExp(`(?<!\\w)(?:${YEAR})(?!\\w)`, 'g')
/**
 * Whether the text after a dash describes the version and is not a name:
 * "Sped Up", "Unplugged", "Acoustic Session", "Live in Paris", 'From
 * "Movie"'. Every word has to be a version word, so "Piano Man" and "Guest
 * Remix" are not notes. The words are the ones titles are compared by.
 */
export function isVersionNote(text: string): boolean {
  const note = text.normalize('NFKD').replace(/\p{M}/gu, '').trim()
  if (LIVE_A_NOTE.test(text.normalize('NFC'))) return true
  if (LIVE_AT_NOTE.test(note) || FROM_FILM.test(note)) return true
  if (LIVE_ABROAD_IN.test(note)) return true
  if (/^bonus\s+track$/i.test(note)) return true
  if (!HAS_VERSION.test(note)) return false
  return !hasWords(
    note
      .replace(new RegExp(`\\b(?:${VERSION_WORD})(?![\\p{L}\\p{N}])`, 'giu'), ' ')
      .replace(NOTE_WORDS, ' ')
      .replace(NOTE_QUALIFIER, ' ')
      .replace(NOTE_YEAR, ' '),
  )
}
const LATIN = /\p{Script=Latin}/u
// A channel name is the artist's name with the service's own suffix.
const CHANNEL_SUFFIX = /(?<=\S)(\s+-\s+Topic|\s+Official|\s*VEVO)$/i
/** The artist a channel is named after: "Depeche Mode" for "Depeche Mode Official", "DepecheMode" for "DepecheModeVEVO". */
export const channelArtist = (channel: string) => channel.trim().replace(CHANNEL_SUFFIX, '')
const SPELLED_I = /(?<=\p{L})!(?=\p{L})/gu
// A "$" that touches a letter, or follows another such "$", stands for an "s".
const SPELLED_S = /\$(?=\p{L})|(?<=[\p{L}$])\$/gu
/**
 * The credit as the artist would write it: no channel suffix, and "P!nk",
 * "Ke$ha", "Ty Dolla $ign" and "Joey Bada$$" spelled out.
 */
const credit = (artist: string) =>
  artist
    // One space for each run: the patterns below take far too long on a long one.
    .replace(/\s+/g, ' ')
    .trim()
    .replace(CHANNEL_SUFFIX, '')
    // "BTS (방탄소년단)" gives the name a second time in its own script. Only a
    // bracket with no Latin letter beside a Latin name is read so: "Nirvana
    // (UK)" is another band than "Nirvana".
    .replace(/\s*[(（]([^()（）]*)[)）]/g, (whole, inside: string, at: number, all: string) =>
      /\p{L}/u.test(inside) &&
      !LATIN.test(inside) &&
      LATIN.test(all.slice(0, at) + all.slice(at + whole.length))
        ? ''
        : whole,
    )
    .replace(SPELLED_I, 'i')
    .replace(SPELLED_S, 's')
/**
 * A name as one word, for telling whether two spellings name the same act:
 * no accents, no punctuation, "P!nk" as "pink". Unlike a credit, nothing is
 * taken off it: a channel suffix is the caller's to remove.
 */
export const nameKey = (name: string) =>
  fold(name.replace(SPELLED_I, 'i').replace(SPELLED_S, 's')).replace(/\s+/g, '')
/** Every credited artist, so "A & B" matches "A" and "A, B". "The Beatles" is listed as "beatles". */
export function artistSet(artist: string): string[] {
  return (
    credit(artist)
      .split(
        // "with" and "and" separate two names only when a name stands on both
        // sides: "With Confidence" and "And One" are each one name. So does
        // "x": it ends the name in "Lil Nas X & Jack Harlow" and "Generation
        // X", where a separator or nothing follows it. "/" separates only
        // with a space on each side, so "AC/DC" is one name.
        /\s*(?:,|，|、|&|\+|·|;|×|\s\/\s|\svs\.?\s|\sx(?=\s+(?![,，、&+·;×/]|(?:feat|ft|featuring|with|and|vs|x)\b)\S)|\bfeat\.?(?=\s)|\bft\.?(?=\s)|\bfeaturing\b|(?<=\S\s+)(?:with|and)\b(?=\s+\S))\s*/i,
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
type TitleRead = { key: string } | { key: null; words: string }
const KEPT_TITLES = 20_000
const titlesRead = new Map<string, TitleRead>()
/**
 * The key of a title that reads the same whoever the artists are. A title with
 * "with" or "w/" in it, where they matter (see `titleKey`), has none, and the
 * words its key can be made of instead. Kept, because a check compares every waiting
 * track with every free entry.
 */
function readTitle(title: string): TitleRead {
  let read = titlesRead.get(title)
  if (!read) {
    const letters = plainLetters(title)
    read = /with|w\//i.test(letters)
      ? { key: null, words: `and with ${fold(letters)}` }
      : { key: titleKey(title) }
    if (titlesRead.size >= KEPT_TITLES) titlesRead.clear()
    titlesRead.set(title, read)
  }
  return read
}
/**
 * Whether the two titles name the same recording. The artists of both tracks
 * say whether "(with X)" in a title is a credit, and so does a credit for X
 * in the other title.
 */
function sameTitle(a: Track, b: Track): boolean {
  const [left, right] = [readTitle(a.title), readTitle(b.title)]
  if (left.key !== null && right.key !== null) return Boolean(left.key) && left.key === right.key
  // A credit or a note only takes text out of a title. What is left of a word
  // is still a part of it: "2012年Remaster" becomes "年".
  const [plain, named] = left.key === null ? [right.key, left] : [left.key, right]
  if (
    plain !== null &&
    named.key === null &&
    plain.split(' ').some((word) => !named.words.includes(word))
  )
    return false
  const artists = creditNames(a.artist, b.artist)
  const key = titleKey(a.title, [...artists, ...titleGuests(b.title)])
  return Boolean(key) && key === titleKey(b.title, [...artists, ...titleGuests(a.title)])
}
export function sameTrack(a: Track, b: Track): boolean {
  if (a.isrc && b.isrc) return a.isrc.toUpperCase() === b.isrc.toUpperCase()
  return sameTitle(a, b) && sameCredit(a, b)
}
/** How well `candidate` fits by title, artist and length, whatever its recording code. */
function scoreByName(source: Track, candidate: Track): number {
  if (!sameTitle(source, candidate)) return 0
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
      : best >= 0.9
        ? SEVERAL_FIT
        : candidates.length
          ? 'No clear match'
          : 'No recording found',
  }
}
export function fingerprint(tracks: Track[]): string {
  return createHash('sha256')
    .update(JSON.stringify(tracks.map((t) => [t.id, t.entryId, t.title, t.artist, t.unavailable])))
    .digest('hex')
}
