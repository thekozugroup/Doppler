'use client'

import * as React from 'react'
import { ArrowRight, Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  otherProvider,
  providerName,
  type Pair,
  type Playlist,
  type Provider,
} from '@/lib/bridge/types'
import { action, count, getJson, message } from './api'

type Auto = 'off' | 'additions' | 'all'

function Choice<T extends string>({
  name,
  value,
  current,
  onChange,
  title,
  children,
}: {
  name: string
  value: T
  current: T
  onChange(value: T): void
  title: string
  children: React.ReactNode
}) {
  return (
    <label className={`choice ${current === value ? 'choice-selected' : ''}`}>
      <input
        type="radio"
        name={name}
        checked={current === value}
        onChange={() => onChange(value)}
        className="mt-1 accent-[hsl(var(--primary))]"
      />
      <span>
        <span className="block font-medium">{title}</span>
        <span className="form-help mt-0.5 block">{children}</span>
      </span>
    </label>
  )
}

/** Create a pair, or edit the options of an existing one. */
export function PairForm({
  pair,
  verifierOn,
  onClose,
  onSaved,
}: {
  pair?: Pair
  verifierOn: boolean
  onClose(): void
  onSaved(notice: string): void
}) {
  const [source, setSource] = React.useState<Provider>(pair?.source || 'apple')
  const [playlists, setPlaylists] = React.useState<Record<Provider, Playlist[]>>({ apple: [], youtube: [] })
  const [sourceId, setSourceId] = React.useState('')
  const [destinationId, setDestinationId] = React.useState('')
  const [mode, setMode] = React.useState<'add' | 'mirror'>(pair?.mode || 'mirror')
  const [auto, setAuto] = React.useState<Auto>(pair?.auto || 'off')
  const [eraCheck, setEraCheck] = React.useState(pair?.eraCheck !== false)
  const [download, setDownload] = React.useState(Boolean(pair?.downloadUrl))
  const [loading, setLoading] = React.useState(!pair)
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState('')
  const load = React.useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      // The server runs one provider operation at a time, so load in order.
      const result: Record<Provider, Playlist[]> = { apple: [], youtube: [] }
      for (const service of ['apple', 'youtube'] as const)
        result[service] = await getJson<Playlist[]>(`?playlists=${service}`)
      setPlaylists(result)
    } catch (err) {
      setError(message(err, 'Could not load playlists. Try again.'))
    } finally {
      setLoading(false)
    }
  }, [])
  React.useEffect(() => {
    if (!pair) void load()
  }, [load, pair])
  const destination = otherProvider(source)
  const appleRemoval = destination === 'apple' && mode === 'mirror'
  const kept = (pair?.skipped?.length || 0) + (pair?.accepted?.length || 0)
  const submit = async (event: React.FormEvent) => {
    event.preventDefault()
    setBusy(true)
    setError('')
    const options = { mode, auto: auto === 'off' ? null : auto, eraCheck, download }
    try {
      if (pair) {
        await action('update', { id: pair.id, ...options })
        onSaved(`Options saved for ${pair.name}. Check it again to see the effect.`)
      } else {
        await action('create', { source, sourceId, destinationId, ...options })
        onSaved('Pair created. Check it now to build the first preview.')
      }
    } catch (err) {
      setError(message(err, 'Could not save the pair. Try again.'))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose()
      }}
    >
      <DialogContent className="max-h-[90dvh] overflow-y-auto overscroll-contain sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{pair ? `Options for ${pair.name}` : 'New playlist pair'}</DialogTitle>
          <DialogDescription>
            {pair ? (
              <>
                <span translate="no">{providerName(pair.source)}</span> leads;{' '}
                <span translate="no">{providerName(destination)}</span> follows. To change
                the playlists or the direction, remove this pair and create a new one.
              </>
            ) : (
              'One playlist leads and the other follows. The leading playlist is only written to when you replace an entry yourself.'
            )}
          </DialogDescription>
        </DialogHeader>
        <form className="space-y-6" onSubmit={submit}>
          {!pair && (
            <>
              <fieldset>
                <legend className="form-legend">Leading service</legend>
                <div className="grid grid-cols-2 gap-2">
                  {(['apple', 'youtube'] as const).map((service) => (
                    <button
                      type="button"
                      key={service}
                      aria-pressed={source === service}
                      className={`choice justify-center font-medium ${source === service ? 'choice-selected' : ''}`}
                      onClick={() => {
                        setSource(service)
                        setSourceId('')
                        setDestinationId('')
                      }}
                    >
                      <span translate="no">{providerName(service)}</span>
                    </button>
                  ))}
                </div>
              </fieldset>
              {loading ? (
                <div className="space-y-4" aria-busy="true" aria-label="Loading playlists">
                  <Skeleton className="h-16" />
                  <Skeleton className="h-16" />
                </div>
              ) : (
                <div className="grid gap-4 sm:grid-cols-[1fr_auto_1fr] sm:items-end">
                  {(
                    [
                      ['source', source, sourceId, setSourceId, playlists[source]],
                      ['destination', destination, destinationId, setDestinationId, playlists[destination].filter((p) => p.editable)],
                    ] as const
                  ).map(([role, service, value, setValue, options], index) => (
                    <React.Fragment key={role}>
                      {index === 1 && (
                        <ArrowRight className="mb-2.5 hidden size-4 text-muted-foreground sm:block" aria-hidden="true" />
                      )}
                      <div className="min-w-0 space-y-2">
                        <Label htmlFor={`${role}-playlist`}>
                          {role === 'source' ? 'Leads' : 'Follows'} ·{' '}
                          <span translate="no">{providerName(service)}</span>
                        </Label>
                        <Select value={value} onValueChange={setValue} disabled={!options.length}>
                          <SelectTrigger id={`${role}-playlist`}>
                            <SelectValue placeholder={options.length ? 'Choose a playlist…' : 'No playlists found'} />
                          </SelectTrigger>
                          <SelectContent>
                            {options.map((playlist) => (
                              <SelectItem key={playlist.id} value={playlist.id}>
                                {playlist.name}
                                {playlist.count !== undefined && (
                                  <span className="text-muted-foreground"> · {count(playlist.count, 'track')}</span>
                                )}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                    </React.Fragment>
                  ))}
                  <p className="form-help sm:col-span-3">
                    Both playlists must already exist. The following playlist must be one you can edit.
                  </p>
                </div>
              )}
            </>
          )}
          <fieldset className="space-y-2">
            <legend className="form-legend">What to sync</legend>
            <Choice<"add" | "mirror"> name="mode" value="mirror" current={mode} onChange={setMode} title="Additions and removals">
              The following playlist ends up with the same tracks as the leading one.
            </Choice>
            <Choice<"add" | "mirror"> name="mode" value="add" current={mode} onChange={setMode} title="Additions only">
              New tracks are copied over. Nothing is ever removed.
            </Choice>
            {appleRemoval && (
              <p className="inline-note">
                Apple’s API cannot remove playlist tracks. Removals are listed for you to make in
                Apple Music, and the rest of the preview waits until you have.
              </p>
            )}
          </fieldset>
          <fieldset className="space-y-2">
            <legend className="form-legend">Applying changes</legend>
            <Choice<Auto> name="auto" value="off" current={auto} onChange={setAuto} title="Review everything">
              Hourly checks build a preview. Nothing is written until you apply it.
            </Choice>
            <Choice<Auto> name="auto" value="additions" current={auto} onChange={setAuto} title="Add verified tracks automatically">
              Tracks with a confident match that pass the original-release check are added
              as they appear. Anything uncertain, and every removal, waits for you.
            </Choice>
            {mode === 'mirror' && !appleRemoval && (
              <Choice<Auto> name="auto" value="all" current={auto} onChange={setAuto} title="Add and remove automatically">
                As above, and removals are applied too, unless a single check would remove
                more than a quarter of the playlist.
              </Choice>
            )}
          </fieldset>
          <div className="divide-y rounded-lg border">
            <div className="option-row p-4">
              <div>
                <Label htmlFor="era-check">Original releases only</Label>
                <p className="form-help">
                  Flag compilations, best-ofs, remixes, live versions, covers and re-recordings
                  {verifierOn ? ', using the built-in rules and the verifier model.' : ', using the built-in rules. Set up a verifier model to catch the cases rules miss.'}
                </p>
              </div>
              <Switch id="era-check" checked={eraCheck} onCheckedChange={setEraCheck} />
            </div>
            <div className="option-row p-4">
              <div>
                <Label htmlFor="download">Download the Apple Music playlist</Label>
                <p className="form-help">
                  Adds it to Library, so its tracks are downloaded and its <code>.m3u8</code> file
                  is rewritten whenever the playlist changes.
                  {pair?.downloadUrl && ' Turning this off stops sync from triggering downloads; remove the playlist in Library to stop downloading it.'}
                </p>
              </div>
              <Switch id="download" checked={download} onCheckedChange={setDownload} />
            </div>
          </div>
          {pair && kept > 0 && (
            <p className="form-help">
              {count(kept, 'decision')} remembered for this pair (tracks skipped or kept as they are).{' '}
              <button
                type="button"
                className="text-link"
                disabled={busy}
                onClick={async () => {
                  setBusy(true)
                  try {
                    await action('update', { id: pair.id, clearSkipped: true, clearAccepted: true })
                    onSaved(`Remembered decisions cleared for ${pair.name}.`)
                  } catch (err) {
                    setError(message(err, 'Could not clear the decisions. Try again.'))
                  } finally {
                    setBusy(false)
                  }
                }}
              >
                Clear them
              </button>
            </p>
          )}
          {error && (
            <p role="alert" className="form-error">
              {error}{' '}
              {!pair && !playlists.apple.length && (
                <button type="button" className="text-link" onClick={() => void load()}>
                  Reload playlists
                </button>
              )}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy || (!pair && (loading || !sourceId || !destinationId))}>
              {busy && <Loader2 className="animate-spin" aria-hidden="true" />}
              {pair ? 'Save options' : 'Create pair'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
