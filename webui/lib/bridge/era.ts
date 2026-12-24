// The built-in checks behind the library rules: what kind of recording a
// track is, read from its title, album and release date. Pure functions with
// no Node imports, so the browser can run the same checks the server does.
//
// The checks only ever raise doubt. They cannot prove a recording follows the
// rules — that takes either a person or the decision model — so the best a
// rule-only verdict can say is `clean`.
import { DEFAULT_RULES, RULE_INFO, type RuleId, type Rules } from './rules.ts'
import type { Track, Verdict } from './types.ts'

const NAME = Object.fromEntries(RULE_INFO.map((rule) => [rule.id, rule.name])) as Record<
  RuleId,
  string
>

const fold = (value: string) =>
  value.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[’‘`]/g, "'")

/** Version notes live in brackets or after a dash: "Song (Live)", "Song - Remix". */
export function qualifiers(title: string): string[] {
  const text = fold(title)
  const parts: string[] = []
  for (const match of text.matchAll(/[([{]([^)\]}]*)[)\]}]/g)) parts.push(match[1])
  const dash = text.replace(/[([{][^)\]}]*[)\]}]/g, ' ').split(/\s[-–—]\s/)
  parts.push(...dash.slice(1))
  return parts.map((part) => part.trim()).filter(Boolean)
}

// Mixes that are the original release rather than a later rework: "Album
// Mix", "Original Stereo Mix", "2009 Stereo Mix". A year alone ("2009 Mix")
// is a later rework and is not listed.
const ORIGINAL_MIX =
  /^((19|20)\d{2}\s+)?(original\s+)?(original|album|single|radio|stereo|mono|7"|7 inch|lp)(\s+(stereo|mono))?$/

/** "Live" as Spanish, Portuguese, Italian and French titles have it. The matcher reads the same words. */
export const LIVE_ABROAD = 'en vivo|en directo|en concierto|ao vivo|dal vivo|en direct|en concert'
// Unlike "live" these are no verb, so they count wherever they stand in an
// album's name. A song's name can start with them: "Ao Vivo e a Cores".
const LIVE_ABROAD_NOTE = new RegExp(`\\b(${LIVE_ABROAD})\\b`)
const LIVE_ABROAD_BARE = new RegExp(`\\S\\s+(${LIVE_ABROAD})\\b`)

const TITLE_RULES: Array<[RegExp, RuleId]> = [
  [/\b(remix(ed|es)?|rmx|rework(ed)?|re-?edit|bootleg|mash-?up|flip)\b/, 'remix'],
  [/\b(live|unplugged|in concert|session|sessions)\b/, 'live'],
  [LIVE_ABROAD_NOTE, 'live'],
  [
    /\b(acoustic|stripped|piano (version|arrangement)|orchestral|orchestra version|strings? version|symphonic)\b/,
    'arrangement',
  ],
  // On its own only: "(Piano Concerto No. 2)" is the name of a work.
  [
    /^((solo )?piano( solo|\s*(&|and|\/)\s*vocals?)?|vocals?\s*(&|and|\/)\s*piano|orchestra|strings|string quartet( version)?)$/,
    'arrangement',
  ],
  // The same: Take 6 is a group.
  [
    // "Take 4, Master Take", "Take 1 / Mono", "Take 2 Mono". Take 6 is also a
    // group, and "Take 5, Pt. 2" a part of the piece.
    /^(alternate|(?!take 5, (pt|part)\b)take \d+((?<!take 6)\s*[/;,].*|(?<!take 6)[\s:–-]+version\b.*|[\s/;,:–-]+(mono|stereo|alternate|outtake|demo|mix|complete|remake|rehearsal|false|breakdown|insert|master|remaster(ed)?|instrumental|take \d+|\d{4})\b.*)?)$/,
    'demo',
  ],
  [
    /\b(karaoke|tribute|cover(ed)?( by| version)?|made famous by|originally performed by|in the style of|as made popular by)\b/,
    'cover',
  ],
  [/\b(instrumental|a cappella|acapella|backing track)\b/, 'instrumental'],
  [
    /\b(re-?record(ed|ing)?|taylor's version|new version|\d{4} version|redux|revisited|reimagined)\b/,
    'rerecording',
  ],
  [
    /\b(demo|alternat(e|ive) (version|take|mix)|alt\.? (take|version)|outtake|rehearsal|early version|rough mix)\b/,
    'demo',
  ],
  [/\b(sped up|slowed|reverb|nightcore|8d( audio)?|bass boosted|tiktok version)\b/, 'altered'],
]

// "Live" as a verb at the end of a name: "Learn to Live", "Long Live", "The Way
// We Live". Only where the words before it leave no doubt, because a missed
// live album is added without a question: "Love You Live" and "All Night Long
// Live" are live albums.
const VERB_LIVE =
  /(^long|\b(?:to|wanna|gonna|gotta|(?:how|where|when|while|way|as|if|why|because) (?:i|you|we|they))) live(?=!?$)/
const withoutVerb = (text: string) => text.replace(VERB_LIVE, '$1')
// "Live" is also a verb, so outside brackets it only counts with a form that
// names a performance: "Song live at Wembley", "Song live in Paris 1987".
// "Live in the Moment" and "We Live In Brooklyn, Baby" are song names.
const BARE_LIVE =
  /\S\s+live at\b|\blive (in|from|on)\b.*\b(19|20)\d{2}\b|\blive (version|performance)\b/
// The same for an album name: "Live at Leeds", "Homecoming: The Live Album",
// "One Night Only Live". "Live Through This" is a studio album.
const ALBUM_LIVE =
  /\b(unplugged|in concert|live (at|in|from|on)|live album)\b|\blive!?$|\blive\b.*\b(19|20)\d{2}$/

// A bare "hits", "ultimate" or "all time" is not listed: "Hits Different",
// "The Ultimate Sin" and "All Time Low" are not compilations.
const ALBUM_RULES: Array<[RegExp, RuleId]> = [
  [
    /\b(greatest hits|best of|very best|essentials?|anthology|collection|collected|definitive|retrospective|number ones|super hits|smash hits|the hits|all[- ]time (greatest|best|favou?rites|hits)|ultimate hits)\b/,
    'compilation',
  ],
  // "#1's", "No. 1's", "Number 1's". A word boundary cannot stand before "#".
  [/(?<![a-z0-9])(#1'?s|no\.? ?1'?s|number 1'?s)(?![a-z0-9])/, 'compilation'],
  [/\bplaylist:/, 'compilation'],
  [
    /\b(now that's what i call|ministry of sound|top \d+|\d+ hits|hits of the|best .* (songs|hits)|(19|20)?\d0'?s (hits|rock|pop|classics|anthems|dance)|power ballads|driving songs|party (hits|mix)|workout|various artists)\b/,
    'compilation',
  ],
  [
    /\b(karaoke|tribute (to|album)|a tribute|covers|cover (versions?|songs|album)|lullaby renditions)\b/,
    'cover',
  ],
  [/\b(remix(es|ed)?|the remixes|dj mix|mixed by|continuous mix)\b/, 'remix'],
]

const withoutCredits = (value: string) =>
  value
    .replace(/[([{][^)\]}]*\b(feat\.?|ft\.?|featuring|with)\b[^)\]}]*[)\]}]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
/**
 * True when the album is only the song released on its own. Apple names every
 * single's album "<title> - Single", so words in it describe the song's name
 * and not a kind of album: "Hits Different - Single", "Live Forever - Single".
 */
function albumIsTheSong(title: string, album: string): boolean {
  const name = withoutCredits(album.replace(/\s[-–—]\s(single|ep)$/, ''))
  return Boolean(name) && name === withoutCredits(title)
}

/** The kinds of recording this track looks like, whatever the rules say about them. */
export function kindsOf(track: Track): RuleId[] {
  const found = new Set<RuleId>()
  const title = fold(track.title)
  for (const part of qualifiers(track.title).map(withoutVerb)) {
    for (const [pattern, issue] of TITLE_RULES) if (pattern.test(part)) found.add(issue)
    const mix = part.match(/^(.*?)\s*\bmix\b/)
    if (mix && !/remix/.test(part) && !ORIGINAL_MIX.test(mix[1].trim())) found.add('remix')
  }
  // Video titles often carry no brackets: "Artist - Song live at Wembley".
  if (BARE_LIVE.test(title) || LIVE_ABROAD_BARE.test(title)) found.add('live')
  if (/\b(cover by|karaoke)\b/.test(title)) found.add('cover')
  // "Slowed Down" alone is a song name, so "slowed" needs its usual company.
  if (
    /\b(sped up|slowed (\+|&|and|n) reverb|slowed( down)? version|nightcore|8d audio)\b/.test(title)
  )
    found.add('altered')
  const album = fold(track.album || '')
  if (album && !albumIsTheSong(title, album)) {
    for (const [pattern, issue] of ALBUM_RULES) if (pattern.test(album)) found.add(issue)
    if (
      ALBUM_LIVE.test(withoutVerb(album)) ||
      LIVE_ABROAD_NOTE.test(album) ||
      qualifiers(album).some((part) => /\b(live|unplugged|in concert)\b/.test(withoutVerb(part)))
    )
      found.add('live')
  }
  if (track.compilation) found.add('compilation')
  if (/^various( artists)?$/.test(fold(track.artist).trim())) found.add('compilation')
  if (
    track.clean ||
    qualifiers(track.title).some((part) => /^(clean|edited|censored)( version| edit)?$/.test(part))
  )
    found.add('clean')
  return [...found]
}

const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Why this recording breaks the rules. Empty when the built-in checks find nothing. */
export function eraIssues(track: Track, rules: Rules = DEFAULT_RULES): string[] {
  const issues = kindsOf(track)
    .filter((kind) => rules.flag[kind])
    .map((kind) => NAME[kind])
  // The date is that of this release. A reissue can carry a later date than
  // the song, which the decision model, or the person, can then clear.
  const year = releaseYear(track)
  if (year !== undefined && rules.yearFrom !== undefined && year < rules.yearFrom)
    issues.push(`Released in ${year}, before ${rules.yearFrom}`)
  if (year !== undefined && rules.yearTo !== undefined && year > rules.yearTo)
    issues.push(`Released in ${year}, after ${rules.yearTo}`)
  return [...issues, ...blockedIssues(track, rules)]
}

/**
 * The blocked words this recording contains. Unlike the other checks this is
 * not a guess from a name: the word is there or it is not. The decision model
 * can therefore never clear it.
 */
export function blockedIssues(track: Track, rules: Rules = DEFAULT_RULES): string[] {
  if (!rules.blocked.length) return []
  const text = fold([track.title, track.artist, track.album || ''].join(' \n '))
  return rules.blocked
    .filter((word) =>
      new RegExp(`(?<![\\p{L}\\p{N}])${escape(fold(word))}(?![\\p{L}\\p{N}])`, 'u').test(text),
    )
    .map((word) => `Contains “${word}”`)
}

export function ruleVerdict(track: Track, rules: Rules = DEFAULT_RULES): Verdict {
  const issues = eraIssues(track, rules)
  return { status: issues.length ? 'suspect' : 'clean', by: 'rules', issues }
}

export const releaseYear = (track: Track): number | undefined => {
  const year = Number((track.releaseDate || '').slice(0, 4))
  return year >= 1880 && year <= 2200 ? year : undefined
}

/**
 * Order equally good matches so the best one comes first: recordings
 * no rule objects to, then the earliest release date. Stable otherwise.
 */
export function rankByEra<T extends Track>(tracks: T[], rules: Rules = DEFAULT_RULES): T[] {
  return tracks
    .map((track, index) => ({
      track,
      index,
      suspect: eraIssues(track, rules).length ? 1 : 0,
      date: track.releaseDate || '9999',
    }))
    .sort((a, b) => a.suspect - b.suspect || a.date.localeCompare(b.date) || a.index - b.index)
    .map((item) => item.track)
}

/** One line of release context for a track, e.g. "Thriller · 1982". */
export function releaseLine(track: Track): string {
  return [track.album, releaseYear(track)].filter(Boolean).join(' · ')
}
