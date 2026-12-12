import type { Metadata } from 'next'
import { redirect } from 'next/navigation'
import { cookies } from 'next/headers'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { SESSION_COOKIE } from '@/proxy'

export const dynamic = 'force-dynamic'
export const metadata: Metadata = { title: 'Sign in' }

/*
 * The one page outside the auth check.
 *
 * It exists because a browser cannot put an Authorization header on a document
 * request, and EventSource cannot send one at all — so with only header auth,
 * setting WEBUI_AUTH_TOKEN made the UI unreachable from a browser. Submitting
 * here stores the token in an httpOnly cookie that every subsequent request,
 * including the log stream, carries automatically.
 */
export default async function SignInPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string; error?: string }>
}) {
  const query = await searchParams

  async function signIn(formData: FormData) {
    'use server'
    const token = process.env.WEBUI_AUTH_TOKEN || ''
    const supplied = String(formData.get('token') || '')
    const next = String(formData.get('next') || '/')
    // Only same-origin paths, so a crafted link cannot bounce someone offsite.
    const target = next.startsWith('/') && !next.startsWith('//') ? next : '/'

    if (!token || supplied !== token) {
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

      <div className="flex flex-col gap-2">
        <Label htmlFor="token">Access token</Label>
        <Input
          id="token"
          name="token"
          type="password"
          autoComplete="current-password"
          autoFocus
          required
          aria-invalid={query.error ? true : undefined}
          aria-describedby={query.error ? 'token-error token-help' : 'token-help'}
          className="font-mono"
        />
        {query.error ? (
          <p id="token-error" role="alert" className="form-error">
            That token does not match. Check it and try again.
          </p>
        ) : null}
        <p id="token-help" className="form-help">
          This is the value of <code>WEBUI_AUTH_TOKEN</code> in the server’s <code>.env</code>{' '}
          file.
        </p>
      </div>

      <input type="hidden" name="next" value={query.next || '/'} />

      <Button type="submit" size="field">
        Sign in
      </Button>
    </form>
  )
}
