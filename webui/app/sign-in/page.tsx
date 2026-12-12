import type { Metadata } from 'next'
import { redirect } from 'next/navigation'
import { cookies } from 'next/headers'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { describedBy, Field } from '@/components/ui/field'
import { SESSION_COOKIE, timingSafeEqual } from '@/proxy'

export const dynamic = 'force-dynamic'
export const metadata: Metadata = { title: 'Sign in' }

/*
 * The one page outside the auth check.
 *
 * A browser cannot put an Authorization header on a page request, and the log
 * stream cannot send one at all. Submitting this form stores the token in an
 * httpOnly cookie instead, which every later request carries.
 */
export default async function SignInPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string; error?: string; ended?: string }>
}) {
  const query = await searchParams

  async function signIn(formData: FormData) {
    'use server'
    const token = process.env.WEBUI_AUTH_TOKEN || ''
    const supplied = String(formData.get('token') || '')
    const next = String(formData.get('next') || '/')
    // Only same-origin paths, so a crafted link cannot bounce someone offsite.
    const target = next.startsWith('/') && !next.startsWith('//') ? next : '/'

    // The same constant-time comparison the request check uses.
    if (!token || !(await timingSafeEqual(supplied, token))) {
      redirect(`/sign-in?error=1&next=${encodeURIComponent(target)}`)
    }

    const jar = await cookies()
    jar.set(SESSION_COOKIE, token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      path: '/',
      maxAge: 60 * 60 * 24 * 30,
    })
    redirect(target)
  }

  return (
    <form action={signIn} className="flex w-full max-w-sm flex-col gap-6">
      <div>
        <p className="text-title3 tracking-tight" translate="no">
          Gamdl
        </p>
        <h1 className="mt-6 text-title1">Sign in</h1>
      </div>

      {/* Arriving here in the middle of something needs a reason. */}
      {query.ended && !query.error ? (
        <p role="status" className="inline-note">
          Your session ended. Sign in again to go back to where you were.
        </p>
      ) : null}

      <Field
        label="Access token"
        htmlFor="token"
        error={query.error ? 'That token does not match. Check it and try again.' : null}
        help={
          <>
            This is the value of <code>WEBUI_AUTH_TOKEN</code> in the <code>.env</code> file.
          </>
        }
      >
        <Input
          id="token"
          name="token"
          type="password"
          autoComplete="current-password"
          autoFocus
          required
          aria-invalid={query.error ? true : undefined}
          aria-describedby={describedBy('token', { help: true, error: Boolean(query.error) })}
          className="font-mono"
        />
      </Field>

      <input type="hidden" name="next" value={query.next || '/'} />

      <Button type="submit" size="field">
        Sign in
      </Button>
    </form>
  )
}
