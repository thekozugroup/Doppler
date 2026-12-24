'use client'

import * as React from 'react'

import { Reason, useLoadAgain } from '@/components/reason'
import Link from 'next/link'
import { toast } from 'sonner'

import { Check, Upload } from '@/components/icons'
import { PageHeader } from '@/components/page-header'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import { Skeleton } from '@/components/ui/skeleton'
import { refreshStatus, useStatus } from '@/hooks/use-status'
import { api, type CookieState, errorMessage, actionError } from '@/lib/api'
import { focusContent, restoreLostFocus } from '@/lib/focus'
import { COOKIES_EXPIRING_DAYS, formatRelativeInline } from '@/lib/format'
import { waitingFor } from '@/lib/readiness'
import { cn } from '@/lib/utils'

export function AccountPage() {
  const [state, setState] = React.useState<CookieState | null>(null)
  const [loadError, setLoadError] = React.useState('')
  const [uploading, setUploading] = React.useState(false)
  // The result of the last upload, shown under the button that caused it.
  const [uploadError, setUploadError] = React.useState('')
  const [uploaded, setUploaded] = React.useState<'' | 'checking' | 'saved'>('')
  const inputRef = React.useRef<HTMLInputElement>(null)
  // What still stands between the new sign-in and a download, if anything.
  const waiting = waitingFor(useStatus().data)
  // The confirmation stays open while the removal runs, and shows why it failed.
  const [confirming, setConfirming] = React.useState(false)
  const [removing, setRemoving] = React.useState(false)
  const [removeError, setRemoveError] = React.useState('')

  const load = React.useCallback(async () => {
    try {
      const loaded = await api.cookies()
      setState(loaded)
      setLoadError('')
      return loaded
    } catch (err) {
      // Not knowing is different from "not signed in", so it is not shown as that.
      setLoadError(errorMessage(err, 'The web UI did not answer.'))
    }
  }, [])

  React.useEffect(() => {
    void load()
  }, [load])

  useLoadAgain(load, loadError)

  const upload = async (file: File) => {
    setUploading(true)
    setUploadError('')
    setUploaded('')
    try {
      const result = await api.uploadCookies(file)
      // The upload answers with the new sign-in state, so the heading is right
      // even if the reads below fail.
      setState(result.status)
      setLoadError('')
      // Downloads that failed for want of a sign-in are retried now, not at
      // the next scheduled check.
      const started = await api.sync().then(
        (result) => result.requested,
        () => false,
      )
      // The top bar and Playlists read the sign-in state from the shared status.
      // Both are read before the result is shown, so it is said once and correctly.
      const [reread] = await Promise.all([load(), refreshStatus()])
      if ((reread ?? result.status).expired) {
        setUploadError(
          'That file was saved, but its cookies have already expired. Sign in at music.apple.com again, then export and upload a fresh file.',
        )
        return
      }
      setUploaded(started ? 'checking' : 'saved')
    } catch (err) {
      setUploadError(actionError(err, 'The file was not uploaded.'))
    } finally {
      setUploading(false)
      if (inputRef.current) inputRef.current.value = ''
    }
  }

  const remove = async () => {
    setRemoving(true)
    setRemoveError('')
    try {
      await api.deleteCookies()
      setUploaded('')
      // Shown as removed at once, also if the read below fails.
      setState((current) =>
        current
          ? {
              ...current,
              exists: false,
              activeFile: null,
              soonestExpiry: null,
              daysUntilExpiry: null,
              expired: false,
            }
          : current,
      )
      setLoadError('')
      await Promise.all([load(), refreshStatus()])
      setConfirming(false)
      toast.success('Sign-in removed.')
      // The button that opened the dialog is gone, so focus moves to the page content.
      focusContent()
    } catch (err) {
      setRemoveError(actionError(err, 'The sign-in was not removed.'))
    } finally {
      setRemoving(false)
    }
  }

  const expiring =
    typeof state?.daysUntilExpiry === 'number' &&
    state.daysUntilExpiry >= 0 &&
    state.daysUntilExpiry < COOKIES_EXPIRING_DAYS
  const expired = state?.expired ?? false
  const healthy = state?.exists && !expired

  const title = !state?.exists
    ? 'Not signed in'
    : expired
      ? 'Sign-in expired'
      : expiring
        ? 'Sign-in expires soon'
        : 'Signed in'

  return (
    <div className="page">
      <PageHeader
        title="Apple Music sign-in"
        lede="The downloader signs in with cookies exported from your browser. They last a few months, then need replacing. Playlist sync uses a separate connection, under Sync services in Settings."
      />

      <section aria-label="Sign-in status" className="flex flex-col gap-4">
        {loadError && !state ? (
          <div role="alert">
            <p className="status status-bad status-lead">Sign-in status could not be loaded</p>
            <p className="form-help mt-1">
              <Reason>{loadError}</Reason>
            </p>
            <Button
              variant="secondary"
              className="mt-3"
              onClick={() => void load().then(restoreLostFocus)}
            >
              Try again
            </Button>
          </div>
        ) : !state ? (
          <Skeleton className="h-12" />
        ) : (
          <div>
            <p
              className={cn(
                'status status-lead',
                healthy && !expiring ? 'status-ok' : expiring ? 'status-warn' : 'status-bad',
              )}
            >
              {title}
            </p>
            <p className="form-help mt-1">
              {!state.exists ? (
                'Downloads cannot start until you upload a cookies.txt file.'
              ) : (
                <>
                  Uploaded {formatRelativeInline(state.updatedAt)}.
                  {state.soonestExpiry
                    ? ` ${expired ? 'Expired' : 'Expires'} ${formatRelativeInline(state.soonestExpiry)}.`
                    : ''}
                </>
              )}
            </p>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2">
          {/* The visible button is the control; the file input is only its click target. */}
          <input
            ref={inputRef}
            type="file"
            accept=".txt,text/plain"
            className="sr-only"
            tabIndex={-1}
            aria-hidden="true"
            onChange={(event) => {
              const file = event.target.files?.[0]
              if (file) void upload(file)
            }}
          />
          <Button onClick={() => inputRef.current?.click()} pending={uploading}>
            {uploading ? null : <Upload />}
            {uploading ? 'Uploading…' : state?.exists ? 'Replace sign-in' : 'Upload cookies.txt'}
          </Button>

          {state?.exists ? (
            <Dialog
              open={confirming}
              onOpenChange={(open) => {
                if (removing) return
                setConfirming(open)
                setRemoveError('')
              }}
            >
              <DialogTrigger asChild>
                <Button variant="secondary">Remove sign-in</Button>
              </DialogTrigger>
              <DialogContent busy={removing} className="sm:max-w-md">
                <DialogHeader>
                  <DialogTitle>Remove the stored sign-in?</DialogTitle>
                  <DialogDescription>
                    Downloads stop until a new cookies.txt is uploaded. Music already on disk is not
                    touched.
                  </DialogDescription>
                </DialogHeader>
                {removeError ? (
                  <p role="alert" className="form-error">
                    <Reason>{removeError}</Reason>
                  </p>
                ) : null}
                <DialogFooter>
                  <Button variant="secondary" busy={removing} onClick={() => setConfirming(false)}>
                    Cancel
                  </Button>
                  <Button variant="destructive" pending={removing} onClick={() => void remove()}>
                    {removing ? 'Removing…' : 'Remove sign-in'}
                  </Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>
          ) : null}
        </div>
        {uploadError ? (
          <p role="alert" className="form-error">
            <Reason>{uploadError}</Reason>
          </p>
        ) : null}
        {/* Always on the page, so a result that appears later is announced. */}
        <div role="status" className="empty:hidden">
          {uploaded && !uploadError ? (
            <p className="form-result">
              <Check className="mt-0.5 size-4" />
              <span>
                {waiting
                  ? `Signed in. Playlists will be checked once ${waiting}.`
                  : uploaded === 'checking'
                    ? 'Signed in. All playlists are being checked now.'
                    : 'Signed in. Downloads start at the next scheduled check.'}{' '}
                <Link href="/" className="text-link text-foreground">
                  Go to Playlists
                </Link>
              </span>
            </p>
          ) : null}
        </div>
      </section>

      <section aria-labelledby="export-heading">
        <h2 id="export-heading" className="section-title">
          How to export cookies
        </h2>
        <ol className="list-decimal space-y-2 pl-5 text-subhead marker:text-muted-foreground">
          <li>
            Sign in at <span translate="no">music.apple.com</span> in your browser, with an active
            Apple Music subscription.
          </li>
          <li>
            Install a cookies.txt exporter extension. Search your browser’s extension store for
            “cookies.txt”.
          </li>
          <li>
            With <span translate="no">music.apple.com</span> open, export the cookies for that site.
            Keep the cookies.txt format the extension exports by default (also called Netscape
            format).
          </li>
          <li>
            Upload the exported <code>.txt</code> file here.
          </li>
        </ol>
        <p className="form-help mt-4 max-w-[60ch]">
          The file is stored in the config folder at <code>/config/cookies.txt</code>, readable only
          by its owner, and is sent nowhere except Apple. It gives access to your Apple Music
          account, so treat it like a password.
        </p>
      </section>
    </div>
  )
}
