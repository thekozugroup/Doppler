import { BadgeCheck, Check, WarningTriangle } from '@/components/icons'
import { releaseLine } from '@/lib/bridge/era'
import type { Track, Verdict } from '@/lib/bridge/types'
import { cn } from '@/lib/utils'

/** Title, then artist and release on one quieter line. */
export function TrackText({ track, fallback }: { track?: Track; fallback?: string }) {
  if (!track) return <p className="track-meta">{fallback || 'Unknown track'}</p>
  const release = releaseLine(track)
  return (
    <div className="min-w-0">
      <p className="track-title">{track.title}</p>
      <p className="track-meta">
        {track.artist || 'Unknown artist'}
        {release ? <span> · {release}</span> : null}
      </p>
    </div>
  )
}

/** What the library rules say about a recording, always as icon plus words. */
export function VerdictNote({ verdict }: { verdict?: Verdict }) {
  if (!verdict) return null
  const original = [verdict.originalAlbum, verdict.originalYear].filter(Boolean).join(', ')
  if (verdict.status === 'suspect')
    return (
      <p className={cn('verdict', verdict.accepted ? 'verdict-kept' : 'verdict-suspect')}>
        <WarningTriangle />
        <span>
          {verdict.accepted ? 'Kept anyway: ' : 'Flagged by your rules: '}
          {verdict.issues.join(', ').toLowerCase() || 'flagged'}
          {original ? `. Original: ${original}` : null}
          {verdict.by === 'model' ? ' (decision model)' : null}
        </span>
      </p>
    )
  return (
    <p className="verdict verdict-ok">
      {verdict.status === 'verified' ? <BadgeCheck /> : <Check />}
      <span>
        {verdict.status === 'verified'
          ? `Follows your rules, says the decision model${original ? ` (${original})` : ''}`
          : 'Passed the built-in checks'}
        {verdict.cleared?.length
          ? `. The built-in checks had flagged: ${verdict.cleared.join(', ').toLowerCase()}`
          : null}
      </span>
    </p>
  )
}
