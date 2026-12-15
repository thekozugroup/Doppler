import type { Metadata } from 'next'
import { Suspense } from 'react'

import { PlaylistPage } from './playlist-view'

export const metadata: Metadata = {
  title: 'Playlist',
  description: 'The tracks of one playlist, and what a sync would change.',
}

export default function Page() {
  // The playlist is named in the address, which is only known in the browser.
  return (
    <Suspense>
      <PlaylistPage />
    </Suspense>
  )
}
