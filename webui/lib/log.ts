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
