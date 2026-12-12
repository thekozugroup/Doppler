import type { Metadata } from 'next'
import { LibraryPage } from './library-view'

export const metadata: Metadata = {
  // A page in the root segment does not get the layout's title template.
  title: { absolute: 'Library · Gamdl' },
  description: 'Your Apple Music playlists',
}

export default function Page() {
  return <LibraryPage />
}
