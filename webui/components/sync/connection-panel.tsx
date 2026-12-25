'use client'

import * as React from 'react'

import { Reason } from '@/components/reason'
import { flushSync } from 'react-dom'
import { ArrowUpRight, LinkXmark } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { describedBy, Field } from '@/components/ui/field'
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { actionError, outcomeUnknown, ShownError } from '@/lib/api'
import { providerName, type Provider } from '@/lib/bridge/types'
import { refreshBridge } from '@/hooks/use-bridge'
import { action } from './api'

interface MusicKitInstance {
  authorize(): Promise<string>
}
declare global {
  interface Window {
    MusicKit?: {
      configure(config: {
        developerToken: string
        app: { name: string; build: string }
      }): Promise<MusicKitInstance>
    }
  }
}
async function loadMusicKit(): Promise<void> {
  if (window.MusicKit) return
  await new Promise<void>((resolve, reject) => {
    const script = document.createElement('script')
    script.src = 'https://js-cdn.music.apple.com/musickit/v3/musickit.js'
    script.onload = () => resolve()
    script.onerror = () => {
      script.remove()
      reject(
        new ShownError(
          'Apple’s sign-in script could not load. Check that this browser can reach js-cdn.music.apple.com, then try again.',
        ),
      )
    }
    document.head.appendChild(script)
  })
}

export function ConnectionPanel({
  provider,
  connected,
  youtubeConfigured,
  onClose,
  onChanged,
}: {
  provider: Provider
  connected: boolean
  youtubeConfigured: boolean
  onClose(): void
  /** Called after connecting or disconnecting, with a sentence saying what happened. */
  onChanged(notice: string): void
}) {
  const [developerToken, setDeveloperToken] = React.useState('')
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState('')
  const [tokenError, setTokenError] = React.useState('')
  const name = providerName(provider)
  // What the dialog is for, fixed when it opens. An answer that was lost can
  // have done its work: the dialog then says so and closes. It never turns into
  // its opposite under the hands of the person.
  const [leave] = React.useState(connected)
  React.useEffect(() => {
    if (!busy && connected !== leave)
      onChanged(`${name} is ${connected ? 'connected' : 'disconnected'}.`)
    // `onChanged` is a new function on each draw, and closes the dialog.
  }, [busy, connected, leave, name])
  const leaving = React.useRef(false)
  // Coming back with the browser's Back button can restore this page as it was left.
  React.useEffect(() => {
    const restored = (event: PageTransitionEvent) => {
      if (!event.persisted) return
      leaving.current = false
      setBusy(false)
    }
    window.addEventListener('pageshow', restored)
    return () => window.removeEventListener('pageshow', restored)
  }, [])
  const run = async (fn: () => Promise<void>, what: string) => {
    setBusy(true)
    setError('')
    try {
      await fn()
    } catch (err) {
      // Read before anything is said: what was done after all is then known.
      const latest = outcomeUnknown(err) ? await refreshBridge() : null
      if (!latest || latest.connections[provider] === leave) setError(actionError(err, what))
      setBusy(false)
      return
    }
    // After a redirect to Google has started, the button stays pending until
    // the browser leaves the page.
    if (!leaving.current) setBusy(false)
  }
  const connect = () => {
    if (provider === 'apple' && !developerToken.trim()) {
      // Taken away first, so the same reason is announced again.
      flushSync(() => setTokenError(''))
      setTokenError('Paste your MusicKit developer token first.')
      document.getElementById('developer-token')?.focus()
      return
    }
    return run(
      async () => {
        if (provider === 'youtube') {
          const result = await action<{ url: string }>('connect-youtube')
          leaving.current = true
          window.location.assign(result.url)
          return
        }
        await loadMusicKit()
        if (!window.MusicKit)
          throw new ShownError(
            'Apple Music sign-in is unavailable in this browser. Try another browser.',
          )
        const music = await window.MusicKit.configure({
          developerToken: developerToken.trim(),
          app: { name: 'Doppler', build: '2.0' },
        })
        // Closing Apple's window, or declining in it, rejects without a useful reason.
        const userToken = await music.authorize().catch(() => {
          throw new ShownError(
            'Apple Music sign-in was cancelled or did not finish. Nothing was connected. Select Authorize with Apple to try again.',
          )
        })
        await action('connect-apple', { developerToken: developerToken.trim(), userToken })
        setDeveloperToken('')
        onChanged(`${name} is connected.`)
      },
      provider === 'youtube' ? 'Connecting did not start.' : `${name} was not connected.`,
    )
  }
  const needsSetup = provider === 'youtube' && !youtubeConfigured
  const failure = error ? (
    <p role="alert" className="form-error">
      <Reason>{error}</Reason>
    </p>
  ) : null
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose()
      }}
    >
      <DialogContent busy={busy} className={leave ? 'sm:max-w-md' : 'sm:max-w-lg'}>
        <DialogHeader>
          <DialogTitle>
            {leave ? (
              <>
                Disconnect <span translate="no">{name}</span>?
              </>
            ) : (
              <>
                Connect <span translate="no">{name}</span>
              </>
            )}
          </DialogTitle>
          <DialogDescription>
            {leave
              ? 'Disconnecting removes the saved sign-in from the config folder. Your playlists and syncs are not changed, but they cannot be checked until you connect again. To revoke access completely, also remove Doppler in your account’s connected-apps settings.'
              : provider === 'apple'
                ? 'Playlist access uses MusicKit and is separate from the sign-in for downloads. You need a paid Apple Developer Program membership and an Apple Music subscription.'
                : 'Sign in with Google to read your YouTube Music playlists and apply the changes you approve.'}
          </DialogDescription>
        </DialogHeader>
        {/* A question alone, as in the other dialogs that ask one. */}
        {leave ? (
          failure
        ) : (
          <DialogBody className="space-y-5">
            {provider === 'apple' ? (
              <Field
                label="MusicKit developer token"
                htmlFor="developer-token"
                error={tokenError}
                help={
                  <>
                    A signed token you generate from your MusicKit key. It is stored in the config
                    folder, readable only by its owner. The signing key itself is never needed here.{' '}
                    <a
                      href="https://developer.apple.com/documentation/applemusicapi/generating-developer-tokens"
                      target="_blank"
                      rel="noreferrer"
                      className="text-link text-foreground"
                    >
                      How to generate one
                      <ArrowUpRight className="ml-0.5 inline size-3" />
                      <span className="sr-only"> (opens in a new tab)</span>
                    </a>
                  </>
                }
              >
                <Input
                  id="developer-token"
                  type="password"
                  value={developerToken}
                  onChange={(event) => {
                    setDeveloperToken(event.target.value)
                    setTokenError('')
                  }}
                  // The field is not in a form, so Enter is given its usual meaning here.
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && !busy) void connect()
                  }}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="eyJhbGciOi…"
                  aria-invalid={tokenError ? true : undefined}
                  aria-describedby={describedBy('developer-token', {
                    help: true,
                    error: Boolean(tokenError),
                  })}
                />
              </Field>
            ) : null}
            {needsSetup ? (
              <div className="inline-note">
                <p className="font-medium">Google sign-in is not set up yet</p>
                <p className="mt-1 text-muted-foreground">
                  Create a Google OAuth web client with the YouTube Data API enabled, then set{' '}
                  <code>GOOGLE_CLIENT_ID</code>, <code>GOOGLE_CLIENT_SECRET</code> and{' '}
                  <code>WEBUI_BASE_URL</code> in <code>.env</code> and run{' '}
                  <code>docker compose up -d</code>. Full steps are in{' '}
                  <code>docs/CROSS_PLATFORM_SYNC.md</code>.
                </p>
              </div>
            ) : null}
            {failure}
          </DialogBody>
        )}
        <DialogFooter>
          <Button variant="secondary" busy={busy} onClick={onClose}>
            {leave ? 'Keep connected' : 'Cancel'}
          </Button>
          {leave ? (
            <Button
              variant="destructive"
              pending={busy}
              onClick={() =>
                run(async () => {
                  await action('disconnect', { provider })
                  onChanged(`${name} is disconnected.`)
                }, `${name} was not disconnected.`)
              }
            >
              {busy ? null : <LinkXmark />}
              {busy ? 'Disconnecting…' : 'Disconnect'}
              <span className="sr-only"> {name}</span>
            </Button>
          ) : needsSetup ? null : (
            <Button pending={busy} onClick={() => void connect()}>
              {busy
                ? 'Connecting…'
                : provider === 'apple'
                  ? 'Authorize with Apple'
                  : 'Sign in with Google'}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
