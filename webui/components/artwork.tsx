'use client'

import * as React from 'react'

import { Playlist } from '@/components/icons'
import { cn } from '@/lib/utils'

/*
 * A small square cover, as the music services show beside a playlist or a
 * track. It is decoration: the name is always written next to it. Without a
 * cover, or when the image does not load, a plain tile takes its place so
 * every row keeps the same shape.
 */
export function Artwork({
  src,
  className,
  morph,
}: {
  src?: string | null
  className?: string
  /** Names this cover for the card-to-page transition (see lib/morph.ts). */
  morph?: string
}) {
  const [failed, setFailed] = React.useState(false)
  React.useEffect(() => setFailed(false), [src])
  return (
    <span className={cn('artwork', className)} aria-hidden="true" data-morph={morph}>
      {src && !failed ? (
        // Loaded from the music service's own image host, at the size asked for.
        <img
          src={src}
          alt=""
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
        />
      ) : (
        <Playlist className="size-2/5" />
      )}
    </span>
  )
}
