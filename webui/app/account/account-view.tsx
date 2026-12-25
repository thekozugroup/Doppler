'use client'

import * as React from 'react'

import { PageHeader } from '@/components/page-header'
import { TryAgain } from '@/components/try-again'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { useStatus } from '@/hooks/use-status'
import { cn } from '@/lib/utils'
import { BrowserSignIn } from './browser-sign-in'

const titles = {
  'signed-in': 'Apple Music session saved',
  required: 'Sign in to start downloads',
  expired: 'Sign-in expired. Sign in again.',
  unavailable: 'The downloader cannot access the Apple session',
}

function Command({ action, compose }: { action: 'auth' | 'logout'; compose: string }) {
  const command = `${compose} exec gamdl-downloader doppler ${action}`
  const [feedback, setFeedback] = React.useState('')
  const timer = React.useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  React.useEffect(() => () => clearTimeout(timer.current), [])
  async function copy() {
    clearTimeout(timer.current)
    try {
      await navigator.clipboard.writeText(command)
      setFeedback('Copied')
    } catch {
      setFeedback('Select the command and copy it manually.')
    }
    timer.current = setTimeout(() => setFeedback(''), 4000)
  }
  return (
    <div className="min-w-0">
      <div className="flex flex-wrap items-center gap-2 rounded-lg bg-accent px-3 py-2">
        <code className="min-w-0 flex-1 select-all text-subhead wrap-anywhere text-balance">
          {command}
        </code>
        <Button variant="secondary" size="sm" onClick={() => void copy()}>
          Copy<span className="sr-only"> {action === 'auth' ? 'sign-in' : 'sign-out'} command</span>
        </Button>
      </div>
      <p role="status" className="form-help mt-1 empty:hidden">
        {feedback}
      </p>
    </div>
  )
}

export function AccountPage() {
  const { data, error, refresh } = useStatus()
  const state = data?.downloadAccount
  const saved = state === 'signed-in'
  const compose = data?.trial ? './scripts/trial.sh' : 'docker compose'
  return (
    <div className="page gap-8">
      <PageHeader
        title="Apple Music sign-in"
        lede="This account is for downloads. Playlist sync has its own connection in Settings."
      />
      <section aria-label="Sign-in status" className="flex max-w-2xl flex-col gap-3">
        {error ? (
          <div role="alert">
            <p className="form-error">Doppler could not check the sign-in status.</p>
            <TryAgain className="mt-3" load={refresh} />
          </div>
        ) : !state ? (
          <Skeleton className="h-6 w-56" />
        ) : (
          <div role="status">
            <p className={cn('status status-lead', saved ? 'status-ok' : 'status-bad')}>
              {titles[state]}
            </p>
            <p className="form-help mt-1">
              {state === 'unavailable'
                ? 'Check that the config folder belongs to the downloader user and allows owner-only files.'
                : saved
                  ? 'The next download will check your session. Start with one small playlist.'
                  : 'After upgrading to gamdl 5, sign in again. Existing music and playlists stay in place.'}
            </p>
          </div>
        )}
        {data && !data.downloader.alive ? (
          <p className="form-error">
            Start the downloader first with <code>{compose} up -d gamdl-downloader</code>.
          </p>
        ) : null}
        {data && data.downloader.alive && !data.trial && state !== 'unavailable' && !error ? (
          <BrowserSignIn saved={saved} refresh={refresh} />
        ) : null}
      </section>
      {data && (
        <section className="flex max-w-2xl flex-col gap-3" aria-labelledby="terminal-heading">
          <h2 id="terminal-heading" className="section-title">
            {saved ? 'Sign in again from a terminal' : 'Sign in from a terminal'}
          </h2>
          <p className="text-subhead">
            {data.trial
              ? 'This is a trial. Run this command in the test folder on the Docker host.'
              : 'In the project folder on the Docker host, run this command.'}
          </p>
          <Command action="auth" compose={compose} />
          <p className="form-help">
            Enter your Apple Account email and password in the terminal, then a verification code if
            prompted. This page updates automatically. Never send credentials to an agent.
          </p>
        </section>
      )}
      {saved || state === 'expired' ? (
        <section className="flex max-w-2xl flex-col gap-3" aria-labelledby="logout-heading">
          <h2 className="section-title" id="logout-heading">
            Sign out from a terminal
          </h2>
          <p className="text-subhead">
            Remove the local session and pause downloads. Your files stay in place.
          </p>
          <Command action="logout" compose={compose} />
        </section>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" asChild>
          <a href="/settings">Back to Settings</a>
        </Button>
        {saved ? (
          <Button asChild>
            <a href="/">Open Playlists</a>
          </Button>
        ) : null}
      </div>
    </div>
  )
}
