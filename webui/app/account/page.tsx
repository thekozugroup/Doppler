import type { Metadata } from 'next'
import { AccountPage } from './account-view'

export const metadata: Metadata = {
  title: 'Apple Music sign-in',
  description: 'The cookies the downloader uses to sign in to Apple Music.',
}

export default function Page() {
  return <AccountPage />
}
