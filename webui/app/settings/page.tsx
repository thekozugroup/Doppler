import type { Metadata } from 'next'
import { cookies } from 'next/headers'
import { SESSION_COOKIE } from '@/proxy'
import { SettingsPage } from './settings-view'

export const metadata: Metadata = {
  title: 'Settings',
  description: 'How and where things download',
}

export default async function Page() {
  // Only a browser signed in with the token or password has something to end.
  return <SettingsPage signedIn={(await cookies()).has(SESSION_COOKIE)} />
}
