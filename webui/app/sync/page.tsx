import type { Metadata } from 'next'
import { SyncPage } from './sync-view'

export const metadata: Metadata = {
  title: 'Playlist sync',
  description: 'Sync changes between Apple Music and YouTube Music.',
}
export default function Page() {
  return <SyncPage />
}
