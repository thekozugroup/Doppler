import type { Metadata } from 'next'

import { SignInForm } from './sign-in-form'

export const dynamic = 'force-dynamic'
export const metadata: Metadata = { title: 'Sign in' }

/*
 * The one page outside the auth check.
 *
 * A browser cannot put an Authorization header on a page request, and the log
 * stream cannot send one at all. Signing in here stores the token in an
 * httpOnly cookie instead, which every later request carries.
 */
export default async function SignInPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string; ended?: string }>
}) {
  const query = await searchParams
  return <SignInForm next={query.next || '/'} ended={Boolean(query.ended)} />
}
