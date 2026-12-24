/*
 * Shared display formatting. Kept in one place so a duration reads the same on
 * the library page as it does in the activity log.
 */

/**
 * The downloads sign-in is reported as expiring when fewer days than this are
 * left. The setup notice, the Apple Music sign-in page and get_status of the
 * MCP endpoint use the same number.
 */
export const COOKIES_EXPIRING_DAYS = 7

// The interface is written in English, so dates are too, whatever the browser's language.
const RELATIVE = new Intl.RelativeTimeFormat('en', { numeric: 'auto' })

/** "Just now", "12 minutes ago", or an absolute date once it stops being useful. */
export function formatRelative(value: string | null | undefined): string {
  if (!value) return 'Never'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return 'Never'

  const seconds = Math.round((date.getTime() - Date.now()) / 1000)
  const abs = Math.abs(seconds)

  if (abs < 45) return 'Just now'
  // Each unit ends where it would round up to a whole one of the next, so
  // "60 minutes ago" and "24 hours ago" are never shown.
  if (abs < 3570) return RELATIVE.format(Math.round(seconds / 60), 'minute')
  if (abs < 84600) return RELATIVE.format(Math.round(seconds / 3600), 'hour')
  if (abs < 604800) return RELATIVE.format(Math.round(seconds / 86400), 'day')

  return date.toLocaleDateString('en', { month: 'short', day: 'numeric', year: 'numeric' })
}

/**
 * The same, for use inside a sentence: "5 minutes ago", "just now",
 * "on Mar 11, 2027".
 */
export function formatRelativeInline(value: string | null | undefined): string {
  const text = formatRelative(value)
  return /^[A-Z][a-z]{2} \d/.test(text) ? `on ${text}` : text.toLowerCase()
}

/** A seconds interval in words: "15 minutes", "1 hour", "1.5 hours", "7 days". */
export function formatInterval(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return 'Not set'
  // One decimal at most, and a unit is left for the next when it would read "60 minutes" or "24 hours".
  const tenth = (count: number) => Math.round(count * 10) / 10
  const unit = (count: number, name: string) => `${count} ${name}${count === 1 ? '' : 's'}`
  if (Math.round(seconds) < 60) return unit(Math.round(seconds), 'second')
  if (Math.round(seconds / 60) < 60) return unit(Math.round(seconds / 60), 'minute')
  if (tenth(seconds / 3600) < 24) return unit(tenth(seconds / 3600), 'hour')
  return unit(tenth(seconds / 86400), 'day')
}

/** "every hour", "every 30 minutes": the interval as it reads in a sentence. */
export function formatEvery(seconds: number): string {
  if (seconds === 3600) return 'every hour'
  if (seconds === 86400) return 'every day'
  if (seconds === 604800) return 'every week'
  return `every ${formatInterval(seconds)}`
}

export function formatCount(value: number, singular: string, plural = `${singular}s`): string {
  return `${value.toLocaleString('en')} ${value === 1 ? singular : plural}`
}

/** What an apply did: "Added 2 tracks, removed 1 track". Only what is not zero, and no period. */
export function changedText(added: number, removed: number, automatic = false): string {
  const parts = [
    added ? `added ${formatCount(added, 'track')}` : '',
    removed ? `removed ${formatCount(removed, 'track')}` : '',
  ].filter(Boolean)
  const text = parts.length
    ? `${automatic ? 'automatically ' : ''}${parts.join(', ')}`
    : 'nothing was added or removed'
  return text.charAt(0).toUpperCase() + text.slice(1)
}

/** A message without the names it quotes: a playlist can be called “Cookies & Cream”. */
export const withoutNames = (message: string) => message.replace(/“.*”/g, '“”')
