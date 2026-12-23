'use client'

import * as React from 'react'

import { Button } from '@/components/ui/button'
import { describedBy, Field } from '@/components/ui/field'
import { Input } from '@/components/ui/input'

export function SignInForm({ next, ended }: { next: string; ended: boolean }) {
  const [token, setToken] = React.useState('')
  const [error, setError] = React.useState('')
  const [pending, setPending] = React.useState(false)
  // The token is hidden as it is typed. It can be shown to check it.
  const [shown, setShown] = React.useState(false)
  const field = React.useRef<HTMLInputElement>(null)

  // The "session ended" note is for arriving here. It is not shown again once an attempt is made.
  const [tried, setTried] = React.useState(false)

  const fail = (reason: string) => {
    setError(reason)
    setPending(false)
    field.current?.focus()
  }
  const submit = async (event: React.FormEvent) => {
    event.preventDefault()
    if (pending) return
    setTried(true)
    // Cleared first, so the same reason is read out again when it comes back.
    setError('')
    if (!token) return requestAnimationFrame(() => fail('Enter the access token.'))
    setPending(true)
    try {
      const response = await fetch('/sign-in/submit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, next }),
      })
      const result = (await response.json()) as { target?: string; error?: string }
      if (result.target) window.location.assign(result.target)
      else fail(result.error || 'Sign-in did not work. Try again.')
    } catch {
      // No usable answer: the web UI is not running, or it answered with an error.
      fail(
        'Sign-in did not work, because the web UI gave no usable answer. Check that it is running, then try again.',
      )
    }
  }

  return (
    <form noValidate onSubmit={submit} className="flex w-full max-w-sm flex-col gap-6">
      <div>
        <p className="wordmark" translate="no">
          Gamdl
        </p>
        <h1 className="page-title mt-6">Sign in</h1>
      </div>

      {/* Arriving here in the middle of something needs a reason. */}
      {ended && !tried ? (
        <p role="status" className="inline-note">
          Your session ended. Sign in again to go back to where you were.
        </p>
      ) : null}

      <Field
        label="Access token"
        htmlFor="token"
        error={error || null}
        help={
          <>
            This is the value of <code>WEBUI_AUTH_TOKEN</code> in the <code>.env</code> file.
          </>
        }
      >
        <div className="flex items-center gap-1">
          <Input
            ref={field}
            id="token"
            name="token"
            type={shown ? 'text' : 'password'}
            autoComplete="current-password"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            autoFocus
            value={token}
            onChange={(event) => {
              setToken(event.target.value)
              // What is typed answers the error, as in the other forms.
              setError('')
            }}
            aria-required
            aria-invalid={error ? true : undefined}
            aria-describedby={describedBy('token', { help: true, error: Boolean(error) })}
            className="min-w-0 flex-1 font-mono"
          />
          {/* As wide for either word, so the field does not change size. Focus stays on the button. */}
          <Button
            variant="ghost"
            size="sm"
            aria-pressed={shown}
            aria-controls="token"
            className="min-w-16"
            onClick={() => setShown(!shown)}
          >
            {shown ? 'Hide' : 'Show'}
            <span className="sr-only"> access token</span>
          </Button>
        </div>
      </Field>

      <Button type="submit" size="field" pending={pending}>
        {pending ? 'Signing in…' : 'Sign in'}
      </Button>
    </form>
  )
}
