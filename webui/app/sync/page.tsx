import { redirect } from 'next/navigation'

// Playlist sync used to be a page of its own. Its pairs are now on Playlists.
export default function Page() {
  redirect('/')
}
