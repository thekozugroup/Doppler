'use client'

import * as React from 'react'

import { Reason } from '@/components/reason'
import { ArrowRight, NavArrowRight } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { describedBy, Field } from '@/components/ui/field'
import { Skeleton } from '@/components/ui/skeleton'
import { SegmentedControl, SettingSwitch } from '@/components/setting-row'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  Dialog,
  DialogBody,
  DialogError,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { actionError } from '@/lib/api'
import { optionsAffectPlan } from '@/lib/bridge/options'
import {
  otherProvider,
  providerName,
  type Pair,
  type Playlist,
  type Provider,
} from '@/lib/bridge/types'
import { mentionsReconnect, optionsSummary } from '@/lib/entries'
import { formatCount } from '@/lib/format'
import { cn } from '@/lib/utils'
import { action, readBridge } from './api'
import { ServicesLink } from './services-link'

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
  const id = React.useId()
  return (
    <label className={cn('choice', current === value && 'choice-selected')}>
      {/* Named by the title and described by the rest, not one run-on name. */}
      <input
        type="radio"
        name={name}
        checked={current === value}
        onChange={() => onChange(value)}
        aria-labelledby={`${id}-title`}
        aria-describedby={`${id}-help`}
        className="mt-1"
      />
      <span>
        <span id={`${id}-title`} className="block font-medium">
          {title}
        </span>
        <span id={`${id}-help`} className="form-help mt-0.5 block">
          {children}
        </span>
      </span>
    </label>
  )
}

const CLEARS_NOTE =
  'Saving this change clears the listed changes. Select Check now afterwards to list them again.'

/** Start a sync, or edit the options of an existing one. */
export function PairForm({
  pair,
  waiting = 0,
  verifierOn,
  held,
  toForget,
  onClose,
  onSaved,
}: {
  pair?: Pair
  /** Changes waiting on this sync. Saving an option that decides what a check proposes clears them. */
  waiting?: number
  verifierOn: boolean
  /** An action is running on the page. The server does one thing at a time, so this form waits for it. */
  held: boolean
  /** Opened to forget the remembered decisions: that option is shown and has focus. */
  toForget?: boolean
  onClose(): void
  /** `createdId` is set when a new sync was made, so its first check can start. `cleared` says the save discarded the changes that were waiting. */
  onSaved(notice: string, createdId?: string, cleared?: boolean): void
}) {
  const [source, setSource] = React.useState<Provider>(pair?.source || 'apple')
  const [playlists, setPlaylists] = React.useState<Record<Provider, Playlist[]>>({
    apple: [],
    youtube: [],
  })
  const [sourceId, setSourceId] = React.useState('')
  const [destinationId, setDestinationId] = React.useState('')
  const [mode, setMode] = React.useState<'add' | 'mirror'>(pair?.mode || 'mirror')
  const [auto, setAuto] = React.useState<Auto>(pair?.auto || 'off')
  const [eraCheck, setEraCheck] = React.useState(pair?.eraCheck !== false)
  const [download, setDownload] = React.useState(Boolean(pair?.downloadUrl))
  const [loading, setLoading] = React.useState(!pair)
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState('')
  // Why the playlists could not be listed. Shown where the two lists would be.
  const [loadError, setLoadError] = React.useState('')
  // The lists left unchosen at the last attempt to start the sync.
  const [unchosen, setUnchosen] = React.useState<{ source?: boolean; destination?: boolean }>({})
  // Forget the tracks skipped or kept as they are, when the options are saved.
  const [forget, setForget] = React.useState(false)
  const switches = React.useRef<HTMLDivElement>(null)
  const load = React.useCallback(async () => {
    setLoading(true)
    // "Choose the playlist" was about the lists as they were; these are new.
    setUnchosen({})
    try {
      // The server runs one provider operation at a time, so load in order.
      const result: Record<Provider, Playlist[]> = { apple: [], youtube: [] }
      for (const service of ['apple', 'youtube'] as const)
        result[service] = await readBridge<Playlist[]>(
          `?playlists=${service}`,
          'Your playlists could not be loaded. Select Reload playlists.',
        )
      setPlaylists(result)
      setLoadError('')
    } catch (err) {
      // The reason names the button this form has, not a "try again" it has not.
      setLoadError(
        actionError(err, 'Your playlists could not be loaded.').replace(
          /(then try again|Try again( in a moment)?)\.$/,
          (end) =>
            end.startsWith('then')
              ? 'then select Reload playlists.'
              : end.includes('moment')
                ? 'Select Reload playlists in a moment.'
                : 'Select Reload playlists.',
        ),
      )
    } finally {
      setLoading(false)
    }
  }, [])
  // The lists are read once nothing is running; a read during a check would be refused.
  React.useEffect(() => {
    if (!pair && !held) void load()
  }, [load, pair, held])
  const destination = otherProvider(source)
  // Apple Music does not let apps remove playlist tracks.
  const canRemove = destination !== 'apple'
  const kept = (pair?.skipped?.length || 0) + (pair?.accepted?.length || 0)
  // Removing automatically is only offered where removals can be made, so a
  // choice of it does not outlive the option.
  const canAutoRemove = mode === 'mirror' && canRemove
  const applying: Auto = auto === 'all' && !canAutoRemove ? 'additions' : auto
  // Whether saving the form as it stands discards the changes that wait:
  // the same comparison the server makes. The download switch is not part of it.
  const clears = Boolean(
    pair &&
    waiting > 0 &&
    optionsAffectPlan(pair, {
      mode,
      auto: applying === 'off' ? undefined : applying,
      eraCheck,
      skipped: forget ? undefined : pair.skipped,
      accepted: forget ? undefined : pair.accepted,
    }),
  )
  const submit = async (event: React.FormEvent) => {
    event.preventDefault()
    setError('')
    if (!pair && (!sourceId || !destinationId)) {
      setUnchosen({ source: !sourceId, destination: !destinationId })
      // Focus goes to the first list that still needs a choice, or, when a
      // list is empty and so cannot be used, to the button that reloads it.
      const first = sourceId ? 'destination-playlist' : 'source-playlist'
      const list = document.getElementById(first)
      ;(list?.matches(':disabled') ? document.getElementById('reload-playlists') : list)?.focus()
      return
    }
    const options = { mode, auto: applying === 'off' ? null : applying, eraCheck, download }
    // Nothing was changed: nothing is sent, so the waiting changes are kept.
    if (
      pair &&
      !forget &&
      options.mode === (pair.mode || 'mirror') &&
      options.auto === (pair.auto || null) &&
      options.eraCheck === (pair.eraCheck !== false) &&
      options.download === Boolean(pair.downloadUrl)
    )
      return onClose()
    setBusy(true)
    try {
      if (pair) {
        const result = await action<{ cleared?: boolean }>('update', {
          id: pair.id,
          ...options,
          ...(forget ? { clearSkipped: true, clearAccepted: true } : {}),
        })
        onSaved(
          `Options saved for “${pair.name}”. They apply from the next check.`,
          undefined,
          Boolean(result?.cleared),
        )
      } else {
        const created = await action<{ id?: string }>('create', {
          source,
          sourceId,
          destinationId,
          ...options,
        })
        onSaved('Sync started.', created.id)
      }
    } catch (err) {
      setError(actionError(err, pair ? 'The options were not saved.' : 'The sync was not set up.'))
    } finally {
      setBusy(false)
    }
  }
  const from = providerName(source)
  const to = providerName(destination)
  const optionFields = (
    <>
      <fieldset className="space-y-2">
        <legend className="form-legend">What to sync</legend>
        <Choice<'add' | 'mirror'>
          name="mode"
          value="mirror"
          current={mode}
          onChange={setMode}
          title="Additions and removals"
        >
          {canRemove ? (
            <>
              <span translate="no">{to}</span> ends up with the same tracks as{' '}
              <span translate="no">{from}</span>.
            </>
          ) : (
            <>
              New tracks are copied over. Removals are listed for you to make in{' '}
              <span translate="no">{to}</span>.
            </>
          )}
        </Choice>
        <Choice<'add' | 'mirror'>
          name="mode"
          value="add"
          current={mode}
          onChange={setMode}
          title="Additions only"
        >
          New tracks are copied over. Nothing is ever removed.
        </Choice>
      </fieldset>
      <fieldset className="space-y-2">
        <legend className="form-legend">Applying changes</legend>
        <Choice<Auto>
          name="auto"
          value="off"
          current={applying}
          onChange={setAuto}
          title="Review everything"
        >
          Hourly checks list the changes. Nothing is changed until you apply them.
        </Choice>
        <Choice<Auto>
          name="auto"
          value="additions"
          current={applying}
          onChange={setAuto}
          title="Add verified tracks automatically"
        >
          Tracks with a confident match that pass your library rules are added as they appear.
          Anything uncertain, and every removal, waits for you.
        </Choice>
        {canAutoRemove ? (
          <Choice<Auto>
            name="auto"
            value="all"
            current={applying}
            onChange={setAuto}
            title="Add and remove automatically"
          >
            As above, and removals are applied too, unless a single check would remove more than a
            quarter of the playlist.
          </Choice>
        ) : null}
      </fieldset>
      <div className="option-list" ref={switches}>
        <SettingSwitch
          label="Check against the library rules"
          description={`A recording flagged by your rules is not added until you decide. ${
            verifierOn
              ? 'Uses the built-in checks and the decision model.'
              : 'Uses the built-in checks. Set up a decision model in Settings to catch what they miss.'
          }`}
          checked={eraCheck}
          onChange={setEraCheck}
        />
        <SettingSwitch
          label="Download the Apple Music playlist"
          description={
            <>
              Adds it to the downloads, so its tracks are downloaded and its <code>.m3u8</code> file
              is rewritten whenever the playlist changes.
              {pair?.downloadUrl
                ? ' Turning this off stops playlist sync from starting downloads. To stop downloading the playlist, remove the sync, then remove the playlist.'
                : null}
            </>
          }
          checked={download}
          onChange={setDownload}
        />
        {pair && kept > 0 ? (
          <SettingSwitch
            label={`Forget ${formatCount(kept, 'remembered decision')}`}
            description="Tracks you chose Never add, Keep this recording or Stop listing this for are listed again at the next check. Applies when you save."
            checked={forget}
            onChange={setForget}
          />
        ) : null}
      </div>
    </>
  )
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose()
      }}
    >
      <DialogContent
        busy={busy}
        // The last of the switches. With nothing left to forget it is not there.
        openFocus={
          toForget && kept > 0
            ? () => [...(switches.current?.querySelectorAll('button') || [])].pop() ?? null
            : undefined
        }
        className="sm:max-w-xl"
      >
        <DialogHeader>
          <DialogTitle>{pair ? `Options for “${pair.name}”` : 'Sync two playlists'}</DialogTitle>
          <DialogDescription>
            {pair ? (
              <>
                Tracks are copied from <span translate="no">{from}</span> to{' '}
                <span translate="no">{to}</span>. To change the playlists or the direction, remove
                this sync and add the playlists again.
              </>
            ) : (
              'Choose the playlist to copy from and the playlist to copy to. They are checked every hour.'
            )}
          </DialogDescription>
        </DialogHeader>
        <form className="dialog-form" noValidate onSubmit={submit}>
          <DialogBody className="space-y-6">
            {!pair ? (
              <>
                <div>
                  <p id="leading-service" className="form-legend">
                    Service to copy from
                  </p>
                  <SegmentedControl<Provider>
                    labelledBy="leading-service"
                    value={source}
                    options={[
                      { value: 'apple', label: providerName('apple') },
                      { value: 'youtube', label: providerName('youtube') },
                    ]}
                    onChange={(service) => {
                      setSource(service)
                      setSourceId('')
                      setDestinationId('')
                      setUnchosen({})
                    }}
                  />
                </div>
                {/* The error stays while a reload runs, so its button keeps focus and shows it is working. */}
                {held ? (
                  <p role="status" className="status status-busy">
                    An action is running. Your playlists load when it finishes.
                  </p>
                ) : loadError ? (
                  <div role="alert" className="space-y-3">
                    <p className="form-error">
                      <Reason>{loadError}</Reason>
                    </p>
                    {mentionsReconnect(loadError) ? <ServicesLink className="mr-2" /> : null}
                    <Button
                      variant="secondary"
                      size="sm"
                      pending={loading}
                      onClick={() => void load()}
                    >
                      {loading ? 'Loading…' : 'Reload playlists'}
                    </Button>
                  </div>
                ) : loading ? (
                  <div className="space-y-4" aria-busy="true" aria-label="Loading playlists">
                    <Skeleton className="h-16" />
                    <Skeleton className="h-16" />
                  </div>
                ) : (
                  <div className="grid gap-4 sm:grid-cols-[1fr_auto_1fr] sm:items-start">
                    {(
                      [
                        ['source', source, sourceId, setSourceId, playlists[source]],
                        [
                          'destination',
                          destination,
                          destinationId,
                          setDestinationId,
                          playlists[destination].filter((p) => p.editable),
                        ],
                      ] as const
                    ).map(([role, service, value, setValue, options], index) => (
                      <React.Fragment key={role}>
                        {index === 1 ? (
                          // Below a label and as tall as a field, so the arrow sits level with the two lists.
                          <span className="mt-7 hidden h-10 place-items-center text-muted-foreground sm:grid">
                            <ArrowRight className="size-4" />
                          </span>
                        ) : null}
                        <Field
                          htmlFor={`${role}-playlist`}
                          error={
                            options.length
                              ? unchosen[role]
                                ? `Choose the playlist to copy ${role === 'source' ? 'from' : 'to'}.`
                                : undefined
                              : `No playlists ${role === 'destination' ? 'you can edit ' : ''}were found on ${providerName(service)}. Create one there, then select Reload playlists.`
                          }
                          label={
                            <>
                              {role === 'source' ? 'Copy from' : 'Copy to'} ·{' '}
                              <span translate="no">{providerName(service)}</span>
                            </>
                          }
                        >
                          <Select
                            value={value}
                            onValueChange={(id) => {
                              setValue(id)
                              setUnchosen((current) => ({ ...current, [role]: false }))
                            }}
                            disabled={!options.length}
                          >
                            <SelectTrigger
                              id={`${role}-playlist`}
                              aria-invalid={unchosen[role] ? true : undefined}
                              aria-describedby={describedBy(`${role}-playlist`, {
                                error: Boolean(unchosen[role]) || !options.length,
                              })}
                            >
                              <SelectValue
                                placeholder={
                                  options.length ? 'Choose a playlist' : 'No playlists found'
                                }
                              />
                            </SelectTrigger>
                            <SelectContent>
                              {options.map((playlist) => (
                                <SelectItem key={playlist.id} value={playlist.id}>
                                  {playlist.name}
                                  {playlist.count !== undefined ? (
                                    <span className="text-muted-foreground">
                                      {' '}
                                      · {formatCount(playlist.count, 'track')}
                                    </span>
                                  ) : null}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </Field>
                      </React.Fragment>
                    ))}
                    <p className="form-help sm:col-span-3">
                      Both playlists must already exist. The playlist you copy to must be one you
                      can edit.
                    </p>
                    {playlists[source].length &&
                    playlists[destination].some((p) => p.editable) ? null : (
                      <Button
                        id="reload-playlists"
                        variant="secondary"
                        size="sm"
                        className="justify-self-start sm:col-span-3"
                        onClick={() => void load()}
                      >
                        Reload playlists
                      </Button>
                    )}
                  </div>
                )}
              </>
            ) : null}
            {pair ? (
              optionFields
            ) : held || loadError ? null : (
              <details className="disclosure">
                <summary>
                  <span className="min-w-0 space-y-0.5">
                    <span className="block font-medium">Options</span>
                    <span className="form-help block">
                      {optionsSummary({ mode, auto: applying, rules: eraCheck, download })}
                    </span>
                  </span>
                  <NavArrowRight />
                </summary>
                <div className="disclosure-body">{optionFields}</div>
              </details>
            )}
            {error ? (
              <DialogError className="space-y-3">
                <p className="form-error">
                  <Reason>{error}</Reason>
                </p>
                {mentionsReconnect(error) ? <ServicesLink /> : null}
              </DialogError>
            ) : null}
          </DialogBody>
          <DialogFooter>
            {/* Beside the button it is about. The status is always here, so the note is announced when it appears. Where the dialog is centred, an unseen copy keeps the note's lines while it is empty, so the dialog and its fields do not move when it appears. */}
            {pair ? (
              <div className="max-sm:contents sm:grid sm:basis-full">
                <p
                  aria-hidden="true"
                  className="track-meta invisible col-start-1 row-start-1 max-sm:hidden"
                >
                  {CLEARS_NOTE}
                </p>
                <p
                  id="form-clears"
                  role="status"
                  className="track-meta col-start-1 row-start-1 max-sm:empty:hidden"
                >
                  {clears ? CLEARS_NOTE : ''}
                </p>
              </div>
            ) : null}
            {held && pair ? (
              <p id="form-held" className="track-meta">
                Another action is running. Save when it finishes.
              </p>
            ) : null}
            <Button variant="secondary" onClick={onClose} busy={busy}>
              Cancel
            </Button>
            <Button
              type="submit"
              pending={busy}
              busy={held || (!pair && (loading || Boolean(loadError)))}
              aria-describedby={
                [clears ? 'form-clears' : '', held && pair ? 'form-held' : '']
                  .filter(Boolean)
                  .join(' ') || undefined
              }
            >
              {busy ? (pair ? 'Saving…' : 'Starting…') : pair ? 'Save options' : 'Start syncing'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
