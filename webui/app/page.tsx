import type { Metadata } from 'next'
import { PlaylistsPage } from './playlists-view'

export const metadata: Metadata = {
  // A page in the root segment does not get the layout's title template.
  title: { absolute: 'Playlists · Doppler' },
  description: 'Your playlists, their downloads and their sync with YouTube Music',
}

export default function Page() {
  return <PlaylistsPage />
}
