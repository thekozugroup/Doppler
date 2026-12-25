/** Lines of downloader log history the Activity page starts with, from the stream or from polling. */
export const LOG_HISTORY_LINES = 600

/** The most lines the Activity page holds, and the most that a search of the log finds. */
export const LOG_MAX_LINES = 2000

/** Reads the whole log for a search. It is started anew at 4 MB, which is also the most that is read. */
export const WHOLE_LOG = Number.MAX_SAFE_INTEGER

/** The lines that contain a text, whatever the case. All lines when there is no text. */
export function linesWith(lines: string[], contains: string): string[] {
  const needle = contains.toLowerCase()
  return needle.trim() ? lines.filter((line) => line.toLowerCase().includes(needle)) : lines
}

/**
 * Older installs may have recorded full tool errors. Redact before filtering
 * so neither a download nor a search can expose the contents of a credential.
 * Drop the whole line for quoted values, header lists and signed links.
 */
const privateValues = [
  /\b(?:authorization|bearer|cookie|set-cookie|media-user-token|itua|myacinfo|dqsid|pltvcid|x-apple-[\w-]*token)\b["'\s:=]/i,
  /\b(?:password|passcode|verification[ _-]?code|two[ _-]?factor[ _-]?(?:authentication[ _-]?)?code|one[ _-]?time[ _-]?(?:code|password)|otp|2fa|api[ _-]?key|(?:access|refresh|(?:music[ _-]?)?user|developer|auth|session|id)[ _-]?token|client[ _-]?secret|private[ _-]?key|secret|token)\b["'\s:=]/i,
  /(?:^|[\s"'])[a-z][a-z0-9]{0,50}_[a-z0-9_]{1,80}["']?\s*[:=]/i,
  /\bbasic\s+\S{8}|[a-z]{2,12}:\/\/\S|@[\w.-]{1,128}\.[a-z]{2}|-----BEGIN |^[a-z0-9+/=_-]{48}/i,
]

export function redactLog(value: string): string {
  return value
    .replace(/\x1b\[[0-9;?]*[a-z]/gi, '')
    .replace(/\r/g, '')
    .split('\n')
    .map((line) =>
      line.length > 16_384 || privateValues.some((pattern) => pattern.test(line))
        ? '[private details removed]'
        : line,
    )
    .join('\n')
}
