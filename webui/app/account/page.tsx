import type { Metadata } from 'next'
import { AccountPage } from './account-view'

export const metadata: Metadata = {
  title: 'Apple Music sign-in',
  description: 'Manage the Apple Music sign-in for downloads.',
}

export default function Page() {
  return <AccountPage />
}
