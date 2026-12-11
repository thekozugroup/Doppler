'use client'

import * as React from 'react'
import { toast } from 'sonner'

import { Spinner, Upload } from '@/components/icons'
import { PageHeader } from '@/components/page-header'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import { Skeleton } from '@/components/ui/skeleton'
import { api, ApiError, type CookieState } from '@/lib/api'
import { formatRelative } from '@/lib/format'
import { cn } from '@/lib/utils'

/** formatRelative starts with a capital for standalone use; mid-sentence it should not. */
const inSentence = (text: string) => (/^\d|^[A-Z][a-z]{2} \d/.test(text) ? `on ${text}` : text.toLowerCase())

export function AccountPage() {
  const [state, setState] = React.useState<CookieState | null>(null)
  const [uploading, setUploading] = React.useState(false)
  const inputRef = React.useRef<HTMLInputElement>(null)

  const load = React.useCallback(async () => {
    try {
      setState(await api.cookies())
    } catch {
      setState({ exists: false, activeFile: null, updatedAt: null, soonestExpiry: null, daysUntilExpiry: null, expired: false })
    }
  }, [])

  React.useEffect(() => {
    void load()
  }, [load])

  const upload = async (file: File) => {
    setUploading(true)
    try {
      await api.uploadCookies(file)
      toast.success('Signed in to Apple Music', { description: 'Downloads start on the next sync.' })
      await load()
    } catch (err) {
      toast.error('That file was not accepted', {
        description:
          err instanceof ApiError
            ? err.message
            : 'It should be a Netscape-format cookies.txt export.',
      })
    } finally {
      setUploading(false)
      if (inputRef.current) inputRef.current.value = ''
    }
  }

  const remove = async () => {
    try {
      await api.deleteCookies()
      toast.success('Sign-in removed')
      await load()
    } catch (err) {
      toast.error('Could not remove the cookie file', {
        description: err instanceof ApiError ? err.message : undefined,
      })
    }
  }

  const expiring =
    typeof state?.daysUntilExpiry === 'number' && state.daysUntilExpiry >= 0 && state.daysUntilExpiry < 7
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
        lede="The downloader signs in with cookies exported from your browser. They last a few months, then need replacing."
      />

      <section aria-label="Sign-in status" className="flex flex-col gap-4">
        {!state ? (
          <Skeleton className="h-12" />
        ) : (
          <div role="status">
            <p
              className={cn(
                'status text-callout',
                healthy && !expiring ? 'status-ok' : expiring ? 'status-warn' : 'status-bad',
              )}
            >
              <span className="font-medium text-foreground">{title}</span>
            </p>
            <p className="form-help mt-1">
              {!state.exists ? (
                'Downloads cannot start until you upload a cookies.txt file.'
              ) : (
                <>
                  Uploaded {inSentence(formatRelative(state.updatedAt))}.
                  {state.soonestExpiry
                    ? ` ${expired ? 'Expired' : 'Expires'} ${inSentence(formatRelative(state.soonestExpiry))}.`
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
          <Button onClick={() => inputRef.current?.click()} disabled={uploading}>
            {uploading ? <Spinner /> : <Upload />}
            {uploading ? 'Uploading…' : state?.exists ? 'Replace cookies.txt' : 'Upload cookies.txt'}
          </Button>

          {state?.exists ? (
            <Dialog>
              <DialogTrigger asChild>
                <Button variant="ghost">Remove sign-in</Button>
              </DialogTrigger>
              <DialogContent className="sm:max-w-md">
                <DialogHeader>
                  <DialogTitle>Remove the stored sign-in?</DialogTitle>
                  <DialogDescription>
                    Downloads stop until a new cookies.txt is uploaded. Music already on disk is
                    not touched.
                  </DialogDescription>
                </DialogHeader>
                <DialogFooter>
                  <DialogClose asChild>
                    <Button variant="secondary">Cancel</Button>
                  </DialogClose>
                  <DialogClose asChild>
                    <Button variant="destructive" onClick={() => void remove()}>
                      Remove sign-in
                    </Button>
                  </DialogClose>
                </DialogFooter>
              </DialogContent>
            </Dialog>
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
            With <span translate="no">music.apple.com</span> open, export the cookies for that
            site in Netscape format.
          </li>
          <li>Upload the exported .txt file here.</li>
        </ol>
        <p className="form-help mt-4 max-w-[60ch]">
          The file is stored on this server at <code>/config/cookies.txt</code>, readable only by
          its owner, and is sent nowhere except Apple. It gives access to your Apple Music account,
          so treat it like a password.
        </p>
      </section>
    </div>
  )
}
