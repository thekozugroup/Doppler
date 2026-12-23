// The library rules: what a recording may be for it to belong in the
// playlists. A person sets them in Settings; the built-in checks and the
// decision model both follow them. Pure data and functions with no Node
// imports, so the browser uses the same definitions as the server.

/** A kind of recording that can be flagged or allowed. */
export type RuleId =
  | 'compilation'
  | 'live'
  | 'remix'
  | 'cover'
  | 'rerecording'
  | 'demo'
  | 'instrumental'
  | 'arrangement'
  | 'altered'
  | 'clean'

export interface RuleInfo {
  id: RuleId
  /** The label of the switch, and the reason shown on a flagged track. */
  name: string
  /** One example line, shown under the switch. */
  hint: string
  /** How the decision model is told about it. */
  model: string
}

export const RULE_INFO: RuleInfo[] = [
  {
    id: 'compilation',
    name: 'Compilation album',
    hint: 'Greatest hits, best-of sets, various-artists collections.',
    model:
      'recordings taken from a compilation, greatest hits, best-of, various-artists collection or a soundtrack that merely reuses the song, instead of the album or single the song first appeared on',
  },
  {
    id: 'live',
    name: 'Live recording',
    hint: 'Concerts, sessions, unplugged versions.',
    model: 'live, in-concert, session and unplugged recordings',
  },
  {
    id: 'remix',
    name: 'Remix',
    hint: 'Remixes, DJ mixes, mash-ups, re-edits.',
    model: 'remixes, DJ mixes, mash-ups and re-edits',
  },
  {
    id: 'cover',
    name: 'Cover or karaoke',
    hint: 'Covers, tributes, karaoke and “in the style of” versions.',
    model:
      'covers, tributes, karaoke and sound-alike versions by someone other than the original artist',
  },
  {
    id: 'rerecording',
    name: 'Re-recording',
    hint: 'A later new recording by the same artist, such as “Taylor’s Version”.',
    model: 're-recordings made later by the same artist',
  },
  {
    id: 'demo',
    name: 'Demo or outtake',
    hint: 'Demos, alternate takes, rehearsals, rough mixes.',
    model: 'demos, outtakes, alternate takes and rehearsals',
  },
  {
    id: 'instrumental',
    name: 'Instrumental or a cappella',
    hint: 'Versions without the vocals, or with only the vocals.',
    model: 'instrumental, backing-track and a cappella versions of a song that has vocals',
  },
  {
    id: 'arrangement',
    name: 'Alternate arrangement',
    hint: 'Acoustic, stripped, piano and orchestral versions.',
    model: 'acoustic, stripped, piano and orchestral re-arrangements',
  },
  {
    id: 'altered',
    name: 'Altered audio',
    hint: 'Sped up, slowed, nightcore, 8D, bass boosted.',
    model: 'sped-up, slowed, nightcore, 8D and bass-boosted edits',
  },
  {
    id: 'clean',
    name: 'Clean (censored) version',
    hint: 'The edited version of a song that also exists uncensored.',
    model: 'clean or censored edits of a song whose original is explicit',
  },
]

export interface Rules {
  /** True: a recording of this kind is flagged for a decision. */
  flag: Record<RuleId, boolean>
  /** Recordings released before this year are flagged. */
  yearFrom?: number
  /** Recordings released after this year are flagged. */
  yearTo?: number
  /** A title, artist or album containing one of these is flagged. */
  blocked: string[]
  /** Rules in the person's own words. Only the decision model can apply them. */
  custom: string[]
}

const all = (value: boolean, except: Partial<Record<RuleId, boolean>> = {}) =>
  ({
    ...Object.fromEntries(RULE_INFO.map((rule) => [rule.id, value])),
    ...except,
  }) as Record<RuleId, boolean>

export interface RulePreset {
  id: string
  name: string
  hint: string
  flag: Record<RuleId, boolean>
}
export const RULE_PRESETS: RulePreset[] = [
  {
    id: 'original',
    name: 'Original releases only',
    hint: 'The original studio recording on the album or single it first came out on.',
    flag: all(true, { clean: false }),
  },
  {
    id: 'studio',
    name: 'Studio versions',
    hint: 'The original studio recording, from any album, compilations included.',
    flag: all(true, { clean: false, compilation: false }),
  },
  {
    id: 'artist',
    name: 'Original artist',
    hint: 'Anything by the original artist. Only covers, karaoke and altered audio are flagged.',
    flag: all(false, { cover: true, altered: true }),
  },
  { id: 'none', name: 'Anything', hint: 'Nothing is flagged.', flag: all(false) },
]

export const DEFAULT_RULES: Rules = { flag: RULE_PRESETS[0].flag, blocked: [], custom: [] }

/** The preset whose switches match, or undefined for a custom set. */
export const presetOf = (rules: Rules): RulePreset | undefined =>
  RULE_PRESETS.find((preset) =>
    RULE_INFO.every((rule) => preset.flag[rule.id] === rules.flag[rule.id]),
  )

const YEAR_MIN = 1880
const YEAR_MAX = 2200
const year = (value: unknown): number | undefined => {
  if (value === null || value === undefined || value === '') return undefined
  // `Number([1990])` is 1990. Only a number, or the text of one, is a year.
  const number = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN
  if (!Number.isInteger(number) || number < YEAR_MIN || number > YEAR_MAX)
    throw new Error(`Enter a year between ${YEAR_MIN} and ${YEAR_MAX}, or leave it empty.`)
  return number
}
const lines = (value: unknown, each: number, most: number): string[] =>
  Array.isArray(value)
    ? [
        ...new Set(
          value
            .filter((item): item is string => typeof item === 'string')
            .map((item) => item.replace(/\s+/g, ' ').trim().slice(0, each))
            .filter(Boolean),
        ),
      ].slice(0, most)
    : []

/** Rules from anything: a saved file, a form, an agent. Throws a sentence a person can act on. */
export function cleanRules(input: unknown): Rules {
  const raw = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
  const flags = (raw.flag && typeof raw.flag === 'object' ? raw.flag : {}) as Record<
    string,
    unknown
  >
  const rules: Rules = {
    flag: Object.fromEntries(
      RULE_INFO.map((rule) => [
        rule.id,
        typeof flags[rule.id] === 'boolean' ? flags[rule.id] : DEFAULT_RULES.flag[rule.id],
      ]),
    ) as Record<RuleId, boolean>,
    blocked: lines(raw.blocked, 60, 50),
    custom: lines(raw.custom, 300, 20),
  }
  const from = year(raw.yearFrom)
  const to = year(raw.yearTo)
  if (from !== undefined && to !== undefined && from > to)
    throw new Error('The first year must not be after the last year.')
  if (from !== undefined) rules.yearFrom = from
  if (to !== undefined) rules.yearTo = to
  return rules
}

/** Changes whenever a rule changes what a check would decide, so remembered verdicts can be dropped. */
export const rulesKey = (rules: Rules): string =>
  JSON.stringify([
    RULE_INFO.map((rule) => (rules.flag[rule.id] ? 1 : 0)).join(''),
    rules.yearFrom ?? null,
    rules.yearTo ?? null,
    rules.blocked,
    rules.custom,
  ])

/** True when no rule can flag anything, so there is nothing to check. */
export const rulesEmpty = (rules: Rules): boolean =>
  !RULE_INFO.some((rule) => rules.flag[rule.id]) &&
  rules.yearFrom === undefined &&
  rules.yearTo === undefined &&
  !rules.blocked.length &&
  !rules.custom.length

/** The rules in a sentence or two, for a status line. */
export function describeRules(rules: Rules): string {
  const preset = presetOf(rules)
  const flagged = RULE_INFO.filter((rule) => rules.flag[rule.id]).length
  const parts = [preset ? preset.name : `${flagged} of ${RULE_INFO.length} kinds flagged`]
  if (rules.yearFrom !== undefined || rules.yearTo !== undefined)
    parts.push(
      rules.yearFrom !== undefined && rules.yearTo !== undefined
        ? `${rules.yearFrom} to ${rules.yearTo}`
        : rules.yearFrom !== undefined
          ? `from ${rules.yearFrom}`
          : `up to ${rules.yearTo}`,
    )
  if (rules.blocked.length)
    parts.push(`${rules.blocked.length} blocked ${rules.blocked.length === 1 ? 'word' : 'words'}`)
  if (rules.custom.length)
    parts.push(`${rules.custom.length} of your own ${rules.custom.length === 1 ? 'rule' : 'rules'}`)
  return parts.join(' · ')
}

/** The instructions the decision model works from. */
export function rulesPrompt(rules: Rules): string {
  const flagged = RULE_INFO.filter((rule) => rules.flag[rule.id])
  const allowed = RULE_INFO.filter((rule) => !rules.flag[rule.id])
  const out: string[] = []
  if (flagged.length)
    out.push(`NOT allowed:\n${flagged.map((rule) => `- ${rule.name}: ${rule.model}.`).join('\n')}`)
  if (allowed.length)
    out.push(
      `Allowed, do not flag these:\n${allowed.map((rule) => `- ${rule.name}: ${rule.model}.`).join('\n')}`,
    )
  out.push(
    'Always allowed: remasters and deluxe or expanded reissues of the original album, the single or radio edit released at the time, and the version that was itself the hit single.',
  )
  if (rules.yearFrom !== undefined || rules.yearTo !== undefined)
    out.push(
      `Release year: the song's ORIGINAL release year must be ${[
        rules.yearFrom !== undefined ? `${rules.yearFrom} or later` : '',
        rules.yearTo !== undefined ? `${rules.yearTo} or earlier` : '',
      ]
        .filter(Boolean)
        .join(' and ')}. Judge by when the song first came out, not by the date of a reissue.`,
    )
  if (rules.blocked.length)
    out.push(
      `Not allowed: anything whose title, artist or album contains: ${rules.blocked.join('; ')}.`,
    )
  if (rules.custom.length)
    out.push(
      `The owner's own rules. Apply each one as written:\n${rules.custom.map((rule, index) => `${index + 1}. ${rule}`).join('\n')}`,
    )
  return out.join('\n\n')
}
