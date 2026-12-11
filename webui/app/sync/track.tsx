import { AlertTriangle, BadgeCheck, Check } from 'lucide-react'
import { releaseLine } from '@/lib/bridge/era'
import type { Track, Verdict } from '@/lib/bridge/types'

/** Title, then artist and release on one quieter line. */
export function TrackText({ track, fallback }: { track?: Track; fallback?: string }) {
  if (!track) return <p className="track-meta">{fallback || 'Unknown track'}</p>
  const release = releaseLine(track)
  return (
    <div className="min-w-0">
      <p className="track-title">{track.title}</p>
      <p className="track-meta">
        {track.artist || 'Unknown artist'}
        {release && <span> · {release}</span>}
      </p>
    </div>
  )
}

/** The original-release verdict, always as icon plus words. */
export function VerdictNote({ verdict }: { verdict?: Verdict }) {
  if (!verdict) return null
  const original = [verdict.originalAlbum, verdict.originalYear].filter(Boolean).join(', ')
  if (verdict.status === 'suspect')
    return (
      <p className={`verdict ${verdict.accepted ? 'verdict-kept' : 'verdict-suspect'}`}>
        <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
        <span>
          {verdict.accepted ? 'Kept anyway: ' : 'Not the original release: '}
          {verdict.issues.join(', ').toLowerCase() || 'flagged'}
          {original && `. Original: ${original}`}
          {verdict.by === 'model' && ' (verifier model)'}
        </span>
      </p>
    )
  return (
    <p className="verdict verdict-ok">
      {verdict.status === 'verified' ? (
        <BadgeCheck className="size-3.5 shrink-0" aria-hidden="true" />
      ) : (
        <Check className="size-3.5 shrink-0" aria-hidden="true" />
      )}
      <span>
        {verdict.status === 'verified'
          ? `Original release confirmed by the verifier model${original ? ` (${original})` : ''}`
          : 'Passed the original-release rules'}
      </span>
    </p>
  )
}
