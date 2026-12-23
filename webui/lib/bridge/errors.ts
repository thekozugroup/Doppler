// Turns a thrown value into a sentence a person can act on. Errors written by
// this app already are such sentences and pass through unchanged; errors from
// the runtime (a failed connection, a full disk) are replaced.

const FILE_ERRORS: Record<string, string> = {
  EACCES:
    'The web UI is not allowed to write to its config folder. Check the folder’s permissions, then try again.',
  EPERM:
    'The web UI is not allowed to write to its config folder. Check the folder’s permissions, then try again.',
  EROFS: 'The config folder is read-only. Mount it writable, then try again.',
  ENOSPC: 'The disk that holds the config folder is full. Free some space, then try again.',
}

/**
 * A request that was turned down before anything was written: to a playlist,
 * or to what is remembered about one. The message is a sentence for a person.
 */
export class Refusal extends Error {}

/** A request that got no answer at all, as opposed to an error answer. */
export function unreachable(error: unknown, service: string): Error {
  const timedOut =
    error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')
  return new Error(
    timedOut
      ? `${service} did not answer within 30 seconds. Nothing further was sent. Try again in a few minutes.`
      : `${service} could not be reached. Check the internet connection of the machine that runs the web UI, then try again.`,
  )
}

/** The reason written for a person, or null when the error carries none. */
export function reasonOf(error: unknown): string | null {
  return explain(error, '') || null
}

export function explain(error: unknown, fallback: string): string {
  if (!(error instanceof Error)) return fallback
  const code = (error as NodeJS.ErrnoException).code
  if (code && FILE_ERRORS[code]) return FILE_ERRORS[code]
  // Messages the runtime writes for itself, never for a person.
  if (error instanceof TypeError || error instanceof SyntaxError || error instanceof RangeError)
    return fallback
  if (code && /^E[A-Z]+$/.test(code)) return fallback
  return error.message || fallback
}

/**
 * A request body as an object, or null when it is not JSON or not an object.
 * The caller then answers with a sentence instead of failing on the parse.
 */
export function parseAction(raw: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(raw)
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}
