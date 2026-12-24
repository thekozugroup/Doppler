import type { Pair } from './types.ts'

/** The options of a sync that decide what a check proposes, or what is done with it. */
export type PlanOptions = Pick<Pair, 'mode' | 'auto' | 'eraCheck' | 'skipped' | 'accepted'>

const optionsKey = (options: PlanOptions) =>
  JSON.stringify([
    options.mode,
    options.auto || '',
    options.eraCheck !== false,
    options.skipped || [],
    options.accepted || [],
  ])
/**
 * Whether going from the options `before` to the options `after` makes the
 * last check untrue: the mode, what is applied automatically, the rules
 * check or the remembered decisions differ. Saving such a change discards
 * the changes that wait and marks the sync until it is checked again. This
 * is the one comparison `changeOptions` makes; it reads nothing else, so a
 * page can ask before it saves. Pass whole pairs or just these fields.
 */
export const optionsAffectPlan = (before: PlanOptions, after: PlanOptions): boolean =>
  optionsKey(before) !== optionsKey(after)

/** The values `auto` may have in a request. `null` turns automatic applying off. */
export const AUTO_ERROR = 'auto must be one of "additions", "all" or null.'
/**
 * What `auto` in a request asks for. A value that is none of the three is an
 * error: read as "off", it would switch automatic applying off unasked.
 */
export function autoFrom(value: unknown): { auto: Pair['auto'] } | { error: string } {
  if (value === 'additions' || value === 'all') return { auto: value }
  return value === null ? { auto: undefined } : { error: AUTO_ERROR }
}
