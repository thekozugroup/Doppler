'use client'

import * as React from 'react'
import { Button } from '@/components/ui/button'
import { Field } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import type { LoginState } from '@/lib/download-login'

const messages: Partial<Record<LoginState, string>> = {
  'login-required':
    'To sign in here, set a Doppler access token or username and password first. You can also use the terminal below.',
  'secure-origin':
    'Open Doppler on localhost or at its configured HTTPS address to sign in here. You can also use the terminal below.',
  unavailable:
    'Browser sign-in is unavailable. Check that both containers are running and share the sign-in socket, or use the terminal.',
  expired: 'That verification request expired. Start again with your Apple Account.',
  busy: 'The downloader is busy. Wait for the download or sign-in to finish, then try again.',
  failed: 'Apple Music sign-in did not finish. Check your details and connection, then try again.',
  invalid: 'Check your email, password or six-digit code and try again.',
  limited: 'Too many sign-in attempts. Try again in 10 minutes.',
}

function send(body: Record<string, string>, signal?: AbortSignal): Promise<LoginState> {
  // Never retry a credential submission or follow a redirect with its body.
  return fetch('/api/account', {
    method: 'POST',
    credentials: 'same-origin',
    mode: 'same-origin',
    redirect: 'error',
    cache: 'no-store',
    // WebKit sends a null Origin under no-referrer. Keep the path private
    // while allowing the server to verify the exact origin of this POST.
    referrerPolicy: 'strict-origin',
    headers: { 'Content-Type': 'application/json', 'X-Doppler-Account': '1' },
    body: JSON.stringify(body),
    keepalive: body.action === 'cancel',
    signal,
  })
    .then(async (response) => {
      if (response.status === 401) return 'login-required'
      const reply = await response.json()
      return reply.state ?? 'unavailable'
    })
    .catch(() => 'unavailable')
}

function newId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('')
}

export function BrowserSignIn({
  saved,
  refresh,
}: {
  saved: boolean
  refresh: () => Promise<void>
}) {
  const [state, setState] = React.useState<LoginState>()
  const [pending, setPending] = React.useState(false)
  const [confirm, setConfirm] = React.useState(false)
  const [logoutFailed, setLogoutFailed] = React.useState(false)
  const logout = React.useRef<HTMLButtonElement>(null)
  const email = React.useRef<HTMLInputElement>(null)
  const password = React.useRef<HTMLInputElement>(null)
  const code = React.useRef<HTMLInputElement>(null)
  const attempt = React.useRef<{ id: string; controller: AbortController } | null>(null)
  const clear = React.useCallback(() => {
    for (const field of [email, password, code]) if (field.current) field.current.value = ''
  }, [])
  const stop = React.useCallback(() => {
    clear()
    const current = attempt.current
    attempt.current = null
    if (current) {
      current.controller.abort()
      void send({ action: 'cancel', id: current.id })
    }
  }, [clear])

  React.useEffect(() => {
    if (!window.isSecureContext) {
      setState('secure-origin')
      return
    }
    const controller = new AbortController()
    void send({ action: 'check' }, controller.signal).then((result) => {
      if (!controller.signal.aborted) setState(result)
    })
    const leaving = () => {
      stop()
      setPending(false)
      setState((current) => (current === 'code' ? 'expired' : current))
    }
    window.addEventListener('pagehide', leaving)
    return () => {
      controller.abort()
      window.removeEventListener('pagehide', leaving)
      stop()
    }
  }, [stop])

  React.useEffect(() => {
    if (state !== 'code' || pending) return
    code.current?.focus()
    const timer = setTimeout(() => {
      stop()
      setState('expired')
      requestAnimationFrame(() => email.current?.focus())
    }, 120_000)
    return () => clearTimeout(timer)
  }, [pending, state, stop])

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending) return
    const current = attempt.current ?? { id: newId(), controller: new AbortController() }
    attempt.current = current
    const id = current.id
    setLogoutFailed(false)
    setPending(true)
    const result =
      state === 'code'
        ? send({ action: 'code', id, code: code.current?.value ?? '' }, current.controller.signal)
        : send(
            {
              action: 'start',
              id,
              email: email.current?.value ?? '',
              password: password.current?.value ?? '',
            },
            current.controller.signal,
          )
    clear()
    const next = await result
    if (attempt.current !== current) return
    if (next !== 'code') attempt.current = null
    setState(next)
    if (next === 'signed-in') await refresh()
    else if (next !== 'code') requestAnimationFrame(() => email.current?.focus())
    setPending(false)
    if (next === 'signed-in') requestAnimationFrame(() => logout.current?.focus())
  }

  async function signOut() {
    if (pending) return
    setPending(true)
    const result = await send({ action: 'logout', id: newId() })
    setState(result)
    setLogoutFailed(result === 'failed' || result === 'unavailable')
    setConfirm(false)
    await refresh()
    setPending(false)
    requestAnimationFrame(() => (logout.current ?? email.current)?.focus())
  }

  if (!state) return null
  if (!pending && logoutFailed) {
    return (
      <p role="alert" className="form-error">
        Doppler could not confirm sign-out. Run{' '}
        <code>docker compose exec gamdl-downloader doppler logout</code> on the Docker host.
      </p>
    )
  }
  if (state === 'login-required' || state === 'secure-origin' || state === 'unavailable') {
    return (
      <p className="form-help" role="status">
        {messages[state]}
      </p>
    )
  }
  if (saved) {
    return (
      <section className="flex flex-col gap-3" aria-label="Manage the download session">
        <p className="text-subhead">
          Signing out removes the local session and pauses downloads. Your files stay in place.
        </p>
        <div className="flex flex-wrap gap-2">
          {confirm ? (
            <>
              <Button variant="destructive" pending={pending} onClick={() => void signOut()}>
                Sign out now
              </Button>
              <Button
                variant="ghost"
                busy={pending}
                onClick={() => {
                  setConfirm(false)
                  requestAnimationFrame(() => logout.current?.focus())
                }}
              >
                Keep session
              </Button>
            </>
          ) : (
            <Button ref={logout} variant="secondary" onClick={() => setConfirm(true)}>
              Sign out of downloads
            </Button>
          )}
        </div>
        {messages[state] ? (
          <p role="alert" className="form-error">
            {messages[state]}
          </p>
        ) : null}
      </section>
    )
  }
  const challenge = state === 'code'
  return (
    <form
      autoComplete="off"
      method="post"
      aria-label="Apple Music sign-in"
      onSubmit={submit}
      className="flex max-w-md flex-col gap-4"
    >
      {challenge ? (
        <Field
          htmlFor="apple-code"
          label="Verification code"
          help="Enter the six digits from Apple within two minutes."
        >
          <Input
            key="code"
            ref={code}
            id="apple-code"
            required
            type="password"
            pattern="[0-9]{6}"
            inputMode="numeric"
            maxLength={6}
            autoComplete="off"
            readOnly={pending}
            aria-describedby="apple-code-help"
          />
        </Field>
      ) : (
        <>
          <Field htmlFor="apple-email" label="Apple Account email">
            <Input
              ref={email}
              id="apple-email"
              type="email"
              required
              maxLength={320}
              autoComplete="off"
              spellCheck={false}
              autoCapitalize="none"
              autoCorrect="off"
              readOnly={pending}
            />
          </Field>
          <Field
            htmlFor="apple-password"
            label="Password"
            help="Your Doppler server sends these details to Apple. Doppler saves the session and discards the password and code."
          >
            <Input
              ref={password}
              id="apple-password"
              type="password"
              required
              maxLength={1024}
              autoComplete="off"
              readOnly={pending}
              aria-describedby="apple-password-help"
            />
          </Field>
        </>
      )}
      {!pending && messages[state] ? (
        <p role="alert" className="form-error">
          {messages[state]}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button size="field" type="submit" pending={pending}>
          {pending ? 'Checking…' : challenge ? 'Verify code' : 'Sign in'}
        </Button>
        {challenge || pending ? (
          <Button
            variant="ghost"
            onClick={() => {
              stop()
              setState('cancelled')
              setPending(false)
              requestAnimationFrame(() => email.current?.focus())
            }}
          >
            Cancel
          </Button>
        ) : null}
      </div>
      {state === 'cancelled' ? (
        <p className="form-help" role="status">
          Sign-in cancelled.
        </p>
      ) : null}
      {state === 'signed-out' ? (
        <p className="form-help" role="status">
          Signed out of downloads.
        </p>
      ) : null}
    </form>
  )
}
