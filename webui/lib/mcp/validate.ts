/*
 * Checks the arguments of a tool call against the tool's input schema, as far
 * as the schemas of this server go: required fields, unknown fields, types,
 * enums, number ranges, the length of a text and of a list, and the same one
 * level down for an object or a list.
 * Returns a sentence that names the field, or null when the arguments fit.
 *
 * A field with `const` (the approval flag) is left to the tool, which answers
 * a missing approval with what to do about it.
 */
type Schema = Record<string, unknown>

const typeOf = (value: unknown): string =>
  value === null
    ? 'null'
    : Array.isArray(value)
      ? 'array'
      : typeof value === 'number'
        ? Number.isInteger(value)
          ? 'integer'
          : 'number'
        : typeof value

const fits = (value: unknown, type: string): boolean => {
  const actual = typeOf(value)
  return actual === type || (type === 'number' && actual === 'integer')
}

const article = (word: string) => (/^[aeiou]/.test(word) ? `an ${word}` : `a ${word}`)

/** What was given, in words. A number where a whole number is wanted is a fraction. */
const given = (value: unknown, wanted: string[]) =>
  typeOf(value) === 'number' && wanted.includes('integer') ? 'a fraction' : article(typeOf(value))

function checkValue(value: unknown, schema: Schema, path: string): string | null {
  if ('const' in schema) return null
  const types = Array.isArray(schema.type)
    ? (schema.type as string[])
    : typeof schema.type === 'string'
      ? [schema.type]
      : []
  if (types.length && !types.some((type) => fits(value, type)))
    return `${path} must be ${types.map((type) => (type === 'null' ? 'null' : article(type))).join(' or ')}, not ${given(value, types)}.`
  if (Array.isArray(schema.enum) && !schema.enum.includes(value))
    return `${path} must be one of: ${schema.enum.join(', ')}.`
  if (typeof value === 'number') {
    const { minimum, maximum } = schema
    // With both ends set, one sentence gives the whole range.
    if (typeof minimum === 'number' && typeof maximum === 'number') {
      if (value < minimum || value > maximum)
        return `${path} must be between ${minimum} and ${maximum}.`
    } else if (typeof schema.minimum === 'number' && value < schema.minimum)
      return `${path} must be ${schema.minimum} or more.`
    else if (typeof schema.maximum === 'number' && value > schema.maximum)
      return `${path} must be ${schema.maximum} or less.`
  }
  if (typeof value === 'string' && typeof schema.maxLength === 'number')
    if (value.length > schema.maxLength)
      return `${path} must be at most ${schema.maxLength} characters.`
  if (Array.isArray(value) && typeof schema.maxItems === 'number')
    if (value.length > schema.maxItems)
      return `${path} must have at most ${schema.maxItems} entries.`
  if (Array.isArray(value) && schema.items && typeof schema.items === 'object')
    for (const [index, item] of value.entries()) {
      const problem = checkValue(item, schema.items as Schema, `${path}[${index}]`)
      if (problem) return problem
    }
  if (typeOf(value) === 'object' && schema.properties)
    return checkObject(value as Record<string, unknown>, schema, `${path}.`)
  return null
}

function checkObject(args: Record<string, unknown>, schema: Schema, prefix: string): string | null {
  const properties = (schema.properties || {}) as Record<string, Schema>
  const required = Array.isArray(schema.required) ? (schema.required as string[]) : []
  for (const key of required)
    if (args[key] === undefined && !('const' in (properties[key] || {})))
      return `Missing required argument: ${prefix}${key}.`
  for (const [key, value] of Object.entries(args)) {
    if (!Object.hasOwn(properties, key)) {
      if (schema.additionalProperties !== false) continue
      const known = Object.keys(properties)
      return `Unknown argument: ${prefix}${key}. ${known.length ? `This takes: ${known.join(', ')}.` : 'This takes no arguments.'}`
    }
    if (value === undefined) continue
    const problem = checkValue(value, properties[key], `${prefix}${key}`)
    if (problem) return problem
  }
  return null
}

export function checkArguments(schema: Schema, args: Record<string, unknown>): string | null {
  return checkObject(args, schema, '')
}
