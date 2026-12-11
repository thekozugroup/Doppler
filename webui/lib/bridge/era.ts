// Rules for "is this the original release?". Pure functions with no Node
// imports, so the review screen can run the same checks the server does.
//
// The rules only ever raise doubt. They cannot prove a recording is the
// original — that takes either a person or the verifier model — so the best a
// rule-only verdict can say is `clean`.
import type { Track, Verdict } from './types.ts'

const fold = (value: string) =>
  value
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[’‘`]/g, "'")

/** Version notes live in brackets or after a dash: "Song (Live)", "Song - Remix". */
export function qualifiers(title: string): string[] {
  const text = fold(title)
  const parts: string[] = []
  for (const match of text.matchAll(/[([{]([^)\]}]*)[)\]}]/g)) parts.push(match[1])
  const dash = text.replace(/[([{][^)\]}]*[)\]}]/g, ' ').split(/\s[-–—]\s/)
  parts.push(...dash.slice(1))
  return parts.map((part) => part.trim()).filter(Boolean)
}

// Mixes that are the original release rather than a later rework.
const ORIGINAL_MIX = /^(original|album|single|radio|stereo|mono|7"|7 inch|lp)$/

const TITLE_RULES: Array<[RegExp, string]> = [
  [/\b(remix(ed|es)?|rmx|rework(ed)?|re-?edit|bootleg|mash-?up|flip)\b/, 'Remix'],
  [/\b(live|unplugged|in concert|session|sessions)\b/, 'Live recording'],
  [/\b(acoustic|stripped|piano version|orchestral|symphonic)\b/, 'Alternate arrangement'],
  [/\b(karaoke|tribute|cover(ed)?( by| version)?|made famous by|originally performed by|in the style of|as made popular by)\b/, 'Cover or karaoke'],
  [/\b(instrumental|a cappella|acapella|backing track)\b/, 'Instrumental or a cappella'],
  [/\b(re-?record(ed|ing)?|taylor's version|new version|\d{4} version|redux|revisited|reimagined)\b/, 'Re-recording'],
  [/\b(demo|alternate take|alt\.? take|outtake|rehearsal|early version|rough mix)\b/, 'Demo or outtake'],
  [/\b(sped up|slowed|reverb|nightcore|8d( audio)?|bass boosted|tiktok version)\b/, 'Altered audio'],
]

const ALBUM_RULES: Array<[RegExp, string]> = [
  [/\b(greatest hits|best of|very best|essentials?|anthology|collection|collected|ultimate|definitive|retrospective|number ones|no\.? ?1'?s|#1'?s|playlist:|super hits|all[- ]time|hits)\b/, 'Compilation album'],
  [/\b(now that's what i call|ministry of sound|top \d+|\d+ hits|hits of the|best .* (songs|hits)|(19|20)?\d0'?s (hits|rock|pop|classics|anthems|dance)|power ballads|driving songs|party (hits|mix)|workout|various artists)\b/, 'Compilation album'],
  [/\b(karaoke|tribute|covers?|lullaby renditions)\b/, 'Cover or karaoke'],
  [/\b(live|unplugged|in concert)\b/, 'Live recording'],
  [/\b(remix(es|ed)?|the remixes|mixtape|dj mix|mixed by|continuous mix)\b/, 'Remix'],
]

/** Why this recording may not be the original release. Empty when nothing trips. */
export function eraIssues(track: Track): string[] {
  const found = new Set<string>()
  const title = fold(track.title)
  for (const part of qualifiers(track.title)) {
    for (const [pattern, issue] of TITLE_RULES)
      if (pattern.test(part)) found.add(issue)
    const mix = part.match(/^(.*?)\s*\bmix\b/)
    if (mix && !/remix/.test(part) && !ORIGINAL_MIX.test(mix[1].trim()))
      found.add('Remix')
  }
  // Video titles often carry no brackets: "Artist - Song live at Wembley".
  if (/\blive (at|in|from|on)\b/.test(title)) found.add('Live recording')
  if (/\b(cover by|karaoke|sped up|slowed|nightcore|8d audio)\b/.test(title))
    found.add(/cover|karaoke/.test(title) ? 'Cover or karaoke' : 'Altered audio')
  const album = fold(track.album || '')
  if (album)
    for (const [pattern, issue] of ALBUM_RULES)
      if (pattern.test(album)) found.add(issue)
  if (track.compilation) found.add('Compilation album')
  if (/^various( artists)?$/.test(fold(track.artist).trim()))
    found.add('Compilation album')
  return [...found]
}

export function ruleVerdict(track: Track): Verdict {
  const issues = eraIssues(track)
  return { status: issues.length ? 'suspect' : 'clean', by: 'rules', issues }
}

export const releaseYear = (track: Track): number | undefined => {
  const year = Number((track.releaseDate || '').slice(0, 4))
  return year >= 1880 && year <= 2200 ? year : undefined
}

/**
 * Order equally good matches so the original release comes first: recordings
 * no rule objects to, then the earliest release date. Stable otherwise.
 */
export function rankByEra<T extends Track>(tracks: T[]): T[] {
  return tracks
    .map((track, index) => ({
      track,
      index,
      suspect: eraIssues(track).length ? 1 : 0,
      date: track.releaseDate || '9999',
    }))
    .sort(
      (a, b) =>
        a.suspect - b.suspect ||
        a.date.localeCompare(b.date) ||
        a.index - b.index,
    )
    .map((item) => item.track)
}

/** One line of release context for a track, e.g. "Thriller · 1982". */
export function releaseLine(track: Track): string {
  return [track.album, releaseYear(track)].filter(Boolean).join(' · ')
}
