import type { Metadata } from 'next'
import { cookies, headers } from 'next/headers'
import { SESSION_COOKIE, sessionValue } from '@/proxy'
import { SettingsPage } from './settings-view'

export const metadata: Metadata = {
  title: 'Settings',
  description: 'How and where things download',
}

export default async function Page() {
  // Sign out is offered to a browser that signed in with the access token.
  // With a user name and password alone the browser keeps the password and
  // would sign in again at its next request, so there is nothing to offer.
  const cookie = (await cookies()).get(SESSION_COOKIE)?.value
  // The same goes for a browser that answered the password prompt on an
  // install with both: it sends the password with every request, this one included.
  const basic = /^basic\s/i.test((await headers()).get('authorization') ?? '')
  const signedIn = Boolean(
    !basic && process.env.WEBUI_AUTH_TOKEN && cookie && cookie === (await sessionValue()),
  )
  return <SettingsPage signedIn={signedIn} />
}
