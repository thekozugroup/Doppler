'use client'

import * as React from 'react'

import { Reason, useLoadAgain, useReadBack } from '@/components/reason'
import {
  AgentsGroup,
  ServicesGroup,
  StatusGroup,
  useAgentSettings,
  useGroupsReady,
} from './services'
import { refreshBridge, useBridge } from '@/hooks/use-bridge'
import { Check } from '@/components/icons'
import { PageHeader } from '@/components/page-header'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import {
  NumberField,
  SegmentedControl,
  SettingSelect,
  SettingGroup,
  SettingRow,
  SettingSwitch,
} from '@/components/setting-row'
import { api, type Settings, errorMessage, actionError, outcomeUnknown } from '@/lib/api'
import { formatInterval } from '@/lib/format'
import { restoreLostFocus } from '@/lib/focus'
import { cn } from '@/lib/utils'

const CODECS = [
  { value: 'aac-legacy', label: 'AAC', hint: 'Default. 256 kbps.' },
  { value: 'aac-he', label: 'AAC-HE', hint: 'Smaller files, lower quality.' },
  { value: 'alac', label: 'Lossless', hint: 'ALAC. Apple often refuses it to this sign-in.' },
  { value: 'atmos', label: 'Atmos', hint: 'Spatial audio, where Apple offers it.' },
] as const

const INTERVALS = [900, 1800, 3600, 7200, 21600, 86400]
const UPDATE_INTERVALS = [21600, 43200, 86400, 604800]

/** Preset choices, plus the stored value when it is not one of them, so it is never hidden. */
function intervalOptions(presets: number[], current: number) {
  const values = presets.includes(current) ? presets : [...presets, current].sort((a, b) => a - b)
  return values.map((seconds) => ({ value: String(seconds), label: formatInterval(seconds) }))
}

/** The saved values for just the keys that were sent, so typing in another field is not overwritten. */
function pick(saved: Settings, changes: Partial<Settings>): Partial<Settings> {
  const keys = Object.keys(changes) as (keyof Settings)[]
  return Object.fromEntries(keys.map((key) => [key, saved[key]])) as Partial<Settings>
}

type SaveState = 'idle' | 'saving' | 'saved' | 'failed'
const SAVE_LABEL: Record<SaveState, string> = {
  idle: '',
  saving: 'Saving…',
  saved: 'Saved',
  failed: 'Not saved',
}

const PATH_FIELDS = {
  outputLocation: 'Enter the folder the music is stored in.',
  playlistM3uDir: 'Enter the folder playlist files are written to.',
  albumFolderTemplate: 'Enter a folder pattern, for example {album_artist}/{album}.',
  singleDiscFileTemplate: 'Enter a file pattern, for example {track} {title}.',
} as const
type PathField = keyof typeof PATH_FIELDS
/** Settings that are typed. After a failed save they keep what was typed, to correct or send again. */
const TYPED = new Set<keyof Settings>([...(Object.keys(PATH_FIELDS) as PathField[]), 'concurrency'])
/** Why a typed value cannot be used, or nothing. The server makes the same checks. */
function invalid(field: PathField, value: string): string | undefined {
  if (field === 'outputLocation' || field === 'playlistM3uDir')
    return value.startsWith('/')
      ? undefined
      : 'Enter the full path of a folder inside the container, starting with /.'
  // Every { needs its }, or the downloader cannot fill the pattern in.
  const fields = value.replace(/\{[^{}]*\}/g, '')
  return /[{}]/.test(fields) ? 'Close each field with a brace, for example {album}.' : undefined
}
/** Where the playlist folder is while it follows the music folder. */
const playlistsIn = (musicFolder: string) => `${musicFolder.replace(/\/$/, '')}/playlists`

/*
 * Settings save as they are changed: a switch or a choice at once, a text
 * field when focus leaves it. There is no Save button to forget, so moving to
 * another page cannot lose an edit.
 */
const LEDE =
  'Changes are saved as you make them. Library rules and the decision model have their own Save button.'

export function SettingsPage({ signedIn = false }: { signedIn?: boolean }) {
  const [settings, setSettings] = React.useState<Settings | null>(null)
  // Read here, so the page is drawn once, when every group has its answer.
  const agents = useAgentSettings()
  const groupsReady = useGroupsReady(agents)
  const bridge = useBridge(true)
  const [loadError, setLoadError] = React.useState('')
  // Saves sent and not yet answered, and whether any has been answered.
  const [pending, setPending] = React.useState(0)
  const [savedOnce, setSavedOnce] = React.useState(false)
  // The agents switch saves through its own route and reports here, so it shows in the same status.
  const [agentsFailed, setAgentsFailed] = React.useState(false)
  const agentsSave = React.useCallback((state: 'saving' | 'saved' | 'failed') => {
    setPending((count) => count + (state === 'saving' ? 1 : -1))
    setAgentsFailed(state === 'failed')
    if (state === 'saved') setSavedOnce(true)
  }, [])
  // Why a value was not saved, by setting. Shown under the control it belongs to.
  const [errors, setErrors] = React.useState<Partial<Record<keyof Settings, string>>>({})
  // What the server last confirmed. A failed save returns the form to this.
  const stored = React.useRef<Settings | null>(null)
  // The same, as state, for what is rendered from it.
  const [confirmed, setConfirmed] = React.useState<Settings | null>(null)
  const remember = (saved: Settings) => {
    stored.current = saved
    setConfirmed(saved)
  }
  // Typed values sent and not yet answered. Enter and then leaving the field
  // commit the same text twice; the second is not sent again.
  const inFlight = React.useRef<Partial<Settings>>({})
  // Saves run one after another, so an earlier answer cannot overwrite a later choice.
  const queue = React.useRef<Promise<void>>(Promise.resolve())
  // The number of the latest save sent for each setting. An answer to an
  // earlier one does not change what the form shows for that setting.
  const latest = React.useRef<Partial<Record<keyof Settings, number>>>({})
  const sent = React.useRef(0)

  const load = React.useCallback(async () => {
    try {
      const loaded = await api.settings()
      // Another request for them was answered first. The form may have been edited since.
      if (stored.current) return
      remember(loaded)
      setSettings(loaded)
      setLoadError('')
    } catch (err) {
      if (stored.current) return
      // `settings` stays null, so nothing can be saved over a configuration
      // that was never read.
      setLoadError(errorMessage(err, 'The web UI did not answer.'))
    }
  }, [])

  React.useEffect(() => {
    void load()
  }, [load])

  // A link to one group (/settings#services) lands on it: the group is not in
  // the page until everything has loaded, so the browser's own jump finds
  // nothing. Focus goes to its heading, so the next Tab is its first control.
  const loaded = Boolean(settings) && groupsReady
  React.useEffect(() => {
    if (!loaded || !window.location.hash) return
    const group = document.getElementById(window.location.hash.slice(1))
    const heading = group?.querySelector<HTMLElement>('h2')
    if (!group || !heading) return
    group.scrollIntoView()
    heading.focus({ preventScroll: true })
  }, [loaded])

  // Values whose save got no answer. What was stored is read once the web UI answers.
  const unanswered = React.useRef<Partial<Settings>>({})
  const readBack = useReadBack(() => {
    // In turn with the saves, so an older answer never follows a newer one.
    const reading = queue.current.then(async () => {
      const asked = Object.entries(unanswered.current) as [keyof Settings, unknown][]
      if (!asked.length) return true
      const saved = await api.settings().catch(() => null)
      if (!saved) return false
      unanswered.current = {}
      remember(saved)
      const done = asked
        .filter(([key, value]) => JSON.stringify(saved[key]) === JSON.stringify(value))
        .map(([key]) => key)
      setSettings((current) => {
        if (!current) return current
        const next = { ...current }
        // Text that was edited since stays. It is saved when the field is left.
        for (const key of done) if (!TYPED.has(key)) Object.assign(next, { [key]: saved[key] })
        return next
      })
      setErrors((current) => {
        const next = { ...current }
        for (const [key] of asked)
          if (done.includes(key)) delete next[key]
          else if (next[key])
            next[key] = TYPED.has(key)
              ? 'Not saved. Press Enter in the field to try again.'
              : 'Not saved. Try again.'
        return next
      })
      if (done.length) setSavedOnce(true)
      return true
    })
    queue.current = reading.then(() => undefined)
    return reading
  })
  useLoadAgain(load, loadError)

  const persist = (requested: Partial<Settings>, typed = false) => {
    const changes = Object.fromEntries(
      Object.entries(requested).filter(
        ([key, value]) =>
          !(key in inFlight.current) || inFlight.current[key as keyof Settings] !== value,
      ),
    ) as Partial<Settings>
    if (Object.keys(changes).length === 0) return
    if (typed) Object.assign(inFlight.current, changes)
    const turn = ++sent.current
    for (const key of Object.keys(changes) as (keyof Settings)[]) latest.current[key] = turn
    /** The part of this save that no later save has replaced. */
    const unreplaced = <T extends Partial<Settings>>(values: T): T =>
      Object.fromEntries(
        Object.entries(values).filter(([key]) => latest.current[key as keyof Settings] === turn),
      ) as T
    setPending((count) => count + 1)
    queue.current = queue.current.then(async () => {
      try {
        // The route answers with the stored settings. Show them: it clamps and
        // normalises, and the form should never differ from what is stored.
        const { reloadRequested: _reload, ...saved } = await api.saveSettings(changes)
        remember(saved)
        for (const key of Object.keys(changes) as (keyof Settings)[]) delete unanswered.current[key]
        const shown = unreplaced(changes)
        setSettings((current) => {
          if (!current) return saved
          const next = { ...current, ...pick(saved, shown) }
          // A typed field that was edited again while this save ran keeps
          // what is in it now. It is saved when the field is left.
          if (typed)
            for (const key of Object.keys(shown) as (keyof Settings)[])
              if (String(current[key]).trim() !== String(changes[key]))
                Object.assign(next, { [key]: current[key] })
          return next
        })
        // A save that worked shows the web UI is answering again, so the
        // reasons left under switches and choices, which went back to their
        // stored values, no longer apply. A text field keeps its reason while
        // it still holds text that was not saved.
        setErrors((current) => {
          const next = { ...current }
          for (const key of Object.keys(next) as (keyof Settings)[])
            if (key in shown || !TYPED.has(key)) delete next[key]
          return next
        })
        setSavedOnce(true)
      } catch (err) {
        const said = actionError(err, 'Not saved.')
        if (outcomeUnknown(err)) {
          Object.assign(unanswered.current, unreplaced(changes))
          readBack()
        }
        // A typed value stays in its field, and there is no button to press again.
        const reason = typed
          ? said
              .replace(/ Try again\.$/, ' Press Enter in the field to try again.')
              .replace(/, then try again\.$/, ', then press Enter in the field to try again.')
          : said
        // The reason goes under the control that was changed. What was typed
        // stays in its field, to correct or to send again; a switch or a
        // choice goes back to what is stored. A playlist folder that was only
        // following the music folder was not changed by anyone, so the reason
        // is given once, under the music folder.
        const followed =
          changes.outputLocation !== undefined &&
          changes.playlistM3uDir === playlistsIn(changes.outputLocation)
        setErrors((current) => ({
          ...current,
          ...Object.fromEntries(
            Object.keys(unreplaced(changes))
              .filter((key) => !(followed && key === 'playlistM3uDir'))
              .map((key) => [key, reason]),
          ),
        }))
        if (!typed && stored.current) {
          // A setting changed again since is left as it is: its own save answers for it.
          const back = pick(stored.current, unreplaced(changes))
          setSettings((current) => (current ? { ...current, ...back } : current))
        }
      } finally {
        // Answered, so the same text can be sent again: after a failure that is the retry.
        for (const key of Object.keys(changes) as (keyof Settings)[])
          if (inFlight.current[key] === changes[key]) delete inFlight.current[key]
        setPending((count) => count - 1)
      }
    })
  }

  /** A switch or a choice: show it and save it. */
  const update = <K extends keyof Settings>(key: K, value: Settings[K]) => {
    setSettings((previous) => (previous ? { ...previous, [key]: value } : previous))
    persist({ [key]: value } as Partial<Settings>)
  }

  /** A text field while it is being typed in: shown, not yet saved. */
  const edit = (changes: Partial<Settings>) =>
    setSettings((previous) => (previous ? { ...previous, ...changes } : previous))

  /**
   * Whether the playlist folder follows the music folder: it does while it is
   * the "playlists" folder inside it, in what is typed or in what is stored.
   * The stored pair is checked too, so the link survives the music folder
   * being emptied and typed again.
   */
  const follows = () => {
    const saved = stored.current
    if (!settings || !saved) return false
    return (
      settings.playlistM3uDir === playlistsIn(settings.outputLocation) ||
      (settings.playlistM3uDir === saved.playlistM3uDir &&
        saved.playlistM3uDir === playlistsIn(saved.outputLocation))
    )
  }

  /** A text field when focus leaves it: saved if it changed and is not empty. */
  const commitPaths = () => {
    if (!settings || !stored.current) return
    const nextErrors: Partial<Record<keyof Settings, string>> = {}
    const changes: Partial<Settings> = {}
    // The playlist folder follows the music folder while that is typed. With
    // the music folder emptied or not a full path, what followed is not a
    // folder anyone chose, so it goes back to the stored one, is not saved,
    // and the mistake is reported once, under the music folder.
    const music = settings.outputLocation.trim()
    const followed = follows() && (!music || Boolean(invalid('outputLocation', music)))
    const current = followed
      ? { ...settings, playlistM3uDir: stored.current.playlistM3uDir }
      : settings
    if (followed) setSettings(current)
    for (const field of Object.keys(PATH_FIELDS) as PathField[]) {
      const value = current[field].trim()
      if (!value) nextErrors[field] = `${PATH_FIELDS[field]} The previous value is still in use.`
      else if (invalid(field, value))
        nextErrors[field] = `${invalid(field, value)} The previous value is still in use.`
      // A save of this field still on its way no longer speaks for what the
      // field holds: its answer must not remove this reason.
      if (nextErrors[field]) latest.current[field] = ++sent.current
      // Compared with the value on its way to the server, if there is one:
      // that is what will be stored when it answers.
      else if (value !== (inFlight.current[field] ?? stored.current[field])) changes[field] = value
    }
    setErrors((shown) => {
      const next = { ...shown, ...nextErrors }
      for (const field of Object.keys(PATH_FIELDS) as PathField[])
        if (!nextErrors[field] && !changes[field]) delete next[field]
      return next
    })
    if (Object.keys(changes).length > 0) persist(changes, true)
  }

  // One status for the page: still sending, something shown as not saved, or all saved.
  const saveState: SaveState =
    pending > 0
      ? 'saving'
      : Object.keys(errors).length > 0 || agentsFailed
        ? 'failed'
        : savedOnce
          ? 'saved'
          : 'idle'

  const pathProps = (field: PathField, id: string, described: boolean) => ({
    id,
    value: settings?.[field] ?? '',
    onBlur: commitPaths,
    // Enter saves and leaves focus in the field.
    onKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => {
      if (event.key === 'Enter') commitPaths()
    },
    'aria-invalid': errors[field] ? true : undefined,
    'aria-describedby':
      [described ? `${id}-description` : '', errors[field] ? `${id}-error` : '']
        .filter(Boolean)
        .join(' ') || undefined,
    className: 'font-mono',
    spellCheck: false,
    autoComplete: 'off',
  })

  if (loadError) {
    return (
      <div className="page page-wide">
        <PageHeader title="Settings" />
        <div className="empty-state" role="alert">
          <p className="empty-title">Settings could not be loaded</p>
          <p>
            <Reason>{loadError}</Reason> Nothing has been changed.
          </p>
          {/* Asks again for everything the page reads, so this is the one button. */}
          <Button
            variant="secondary"
            onClick={() =>
              void Promise.allSettled([
                load(),
                bridge.error ? refreshBridge() : null,
                agents.loadError ? agents.load() : null,
              ]).then(restoreLostFocus)
            }
          >
            Try again
          </Button>
        </div>
        <StatusGroup signedIn={signedIn} />
        {/* While the error above shows, a group that could not be read either does not repeat it. */}
        <ServicesGroup quiet />
        <AgentsGroup agents={agents} quiet />
      </div>
    )
  }

  // The placeholder stays until the settings and the three groups above them
  // have all answered (or failed), so nothing is inserted above what is shown.
  if (!settings || !groupsReady) {
    return (
      <div className="page page-wide">
        <PageHeader title="Settings" lede={LEDE} />
        <p className="sr-only" role="status">
          Loading settings
        </p>
        {/* Drawn in the columns of the groups that replace it. */}
        {Array.from({ length: 4 }, (_, i) => (
          <div key={i} className="section-split" aria-hidden="true">
            <Skeleton className="h-6 w-32 lg:mt-4" />
            <Skeleton className="h-32" />
          </div>
        ))}
      </div>
    )
  }

  return (
    <div className="page page-wide">
      {/* Fixed in a corner of the screen, so it is in view from every control and nothing moves when it appears. */}
      <div className="save-anchor">
        <p
          role="status"
          className={cn(
            saveState === 'idle' ? 'sr-only' : 'status save-state',
            saveState === 'saving' && 'status-busy',
            saveState === 'failed' && 'status-bad',
            saveState === 'saved' && 'status-confirm',
          )}
        >
          {saveState === 'saved' ? <Check className="confirm-check" /> : null}
          {SAVE_LABEL[saveState]}
        </p>
      </div>
      <PageHeader title="Settings" lede={LEDE} />

      <StatusGroup signedIn={signedIn} />
      <ServicesGroup />
      <AgentsGroup agents={agents} onSave={agentsSave} />

      <SettingGroup title="Schedule">
        <SettingRow
          error={errors.frequency}
          label="Check downloads every"
          description="Shorter intervals notice changes sooner. They do not download more."
        >
          <SettingSelect
            value={String(settings.frequency)}
            options={intervalOptions(INTERVALS, settings.frequency)}
            onChange={(value) => update('frequency', Number(value))}
          />
        </SettingRow>

        <SettingRow
          error={errors.concurrency}
          htmlFor="concurrency-field"
          label="Playlists at a time"
          description="1 to 8. Higher finishes sooner but sends Apple more requests at once."
        >
          <NumberField
            id="concurrency-field"
            value={settings.concurrency}
            saved={confirmed?.concurrency}
            min={1}
            max={8}
            onCommit={(value) => {
              edit({ concurrency: value })
              // Back at the stored number, there is nothing to send and
              // nothing left unsaved.
              if (value === confirmed?.concurrency)
                setErrors(({ concurrency: _cleared, ...rest }) => rest)
              else persist({ concurrency: value }, true)
            }}
          />
        </SettingRow>
      </SettingGroup>

      <SettingGroup title="Audio">
        <SettingRow
          error={errors.songCodec}
          label="Quality"
          description={
            <>
              A track that Apple does not offer as Lossless or Atmos is downloaded as AAC. If Apple
              refuses a track in the chosen quality, its download fails. AAC is the most reliable.
            </>
          }
        >
          <SegmentedControl
            value={settings.songCodec}
            options={[...CODECS]}
            onChange={(value) => update('songCodec', value)}
          />
        </SettingRow>

        <SettingRow
          error={errors.downloadMode}
          label="Download engine"
          description="N_m3u8DL-RE is faster and more reliable. Switch to yt-dlp only if it is failing."
        >
          <SegmentedControl
            value={settings.downloadMode}
            options={[
              { value: 'nm3u8dlre', label: 'N_m3u8DL-RE' },
              { value: 'ytdlp', label: 'yt-dlp' },
            ]}
            onChange={(value) => update('downloadMode', value)}
          />
        </SettingRow>

        <SettingSwitch
          error={errors.downloadLyrics}
          label="Download synced lyrics"
          description="Saves a lyrics file alongside each track."
          checked={settings.downloadLyrics}
          onChange={(value) => update('downloadLyrics', value)}
        />

        {settings.downloadLyrics ? (
          <SettingRow
            error={errors.lyricsFormat}
            label="Lyrics format"
            description="LRC works in most players."
          >
            <SegmentedControl
              value={settings.lyricsFormat}
              options={[
                { value: 'lrc', label: 'LRC' },
                { value: 'srt', label: 'SRT' },
                { value: 'ttml', label: 'TTML' },
              ]}
              onChange={(value) => update('lyricsFormat', value)}
            />
          </SettingRow>
        ) : null}

        <SettingSwitch
          error={errors.saveCover}
          label="Save cover art as a separate file"
          description="Adds an image file next to the audio. Artwork is embedded either way."
          checked={settings.saveCover}
          onChange={(value) => update('saveCover', value)}
        />

        <SettingSwitch
          error={errors.overwrite}
          label="Re-download existing files"
          description="When off, tracks already on disk are skipped."
          checked={settings.overwrite}
          onChange={(value) => update('overwrite', value)}
        />
      </SettingGroup>

      <SettingGroup
        title="Files and folders"
        description={
          <>
            Paths are inside the container. They map to the host through the volumes in{' '}
            <code>compose.yaml</code>.
          </>
        }
      >
        <SettingRow
          label="Music folder"
          htmlFor="output-location"
          error={errors.outputLocation}
          stacked
        >
          <Input
            {...pathProps('outputLocation', 'output-location', false)}
            onChange={(event) => {
              const next = event.target.value
              // The playlist folder normally lives inside the library. Keep it
              // following along unless it has been pointed somewhere else.
              edit({
                outputLocation: next,
                playlistM3uDir: follows() ? playlistsIn(next) : settings.playlistM3uDir,
              })
            }}
          />
        </SettingRow>

        <SettingRow
          label="Playlist folder"
          description={
            <>
              Where the <code>.m3u8</code> files are written.
            </>
          }
          htmlFor="playlist-dir"
          error={errors.playlistM3uDir}
          stacked
        >
          <Input
            {...pathProps('playlistM3uDir', 'playlist-dir', true)}
            onChange={(event) => edit({ playlistM3uDir: event.target.value })}
          />
        </SettingRow>

        <SettingRow
          label="Album folder pattern"
          description={
            <>
              Fields include <code>{'{album_artist}'}</code>, <code>{'{album}'}</code>,{' '}
              <code>{'{artist}'}</code> and <code>{'{date}'}</code>.
            </>
          }
          htmlFor="album-folder"
          error={errors.albumFolderTemplate}
          stacked
        >
          <Input
            {...pathProps('albumFolderTemplate', 'album-folder', true)}
            onChange={(event) => edit({ albumFolderTemplate: event.target.value })}
          />
        </SettingRow>

        <SettingRow
          label="Track file pattern"
          description={
            <>
              Fields include <code>{'{track}'}</code>, <code>{'{title}'}</code>,{' '}
              <code>{'{artist}'}</code> and <code>{'{disc}'}</code>.
            </>
          }
          htmlFor="track-file"
          error={errors.singleDiscFileTemplate}
          stacked
        >
          <Input
            {...pathProps('singleDiscFileTemplate', 'track-file', true)}
            onChange={(event) => edit({ singleDiscFileTemplate: event.target.value })}
          />
        </SettingRow>

        <SettingSwitch
          error={errors.prunePlaylistEntries}
          label="Leave out tracks without a file"
          description={<>Playlist files then list only tracks that are in the library.</>}
          checked={settings.prunePlaylistEntries}
          onChange={(value) => update('prunePlaylistEntries', value)}
        />

        <SettingSwitch
          error={errors.safeFilenames}
          label="ASCII-only filenames"
          description="Strips emoji and accents. Only for shares that mishandle UTF-8."
          checked={settings.safeFilenames}
          onChange={(value) => update('safeFilenames', value)}
        />
      </SettingGroup>

      <SettingGroup
        title="Updates"
        description="Apple changes its web player often. Current tools keep downloads working."
      >
        <SettingSwitch
          error={errors.autoUpdate}
          label="Keep tools updated"
          description="Installs new N_m3u8DL-RE releases on a schedule. gamdl is updated too if the setting below is on."
          checked={settings.autoUpdate}
          onChange={(value) => update('autoUpdate', value)}
        />

        {settings.autoUpdate ? (
          <>
            <SettingSwitch
              error={errors.autoUpdateGamdl}
              label="Update gamdl automatically"
              description="Installs new gamdl releases on the same schedule. A failed upgrade rolls back to the previous version."
              checked={settings.autoUpdateGamdl}
              onChange={(value) => update('autoUpdateGamdl', value)}
            />
            <SettingRow error={errors.autoUpdateInterval} label="Check for updates every">
              <SettingSelect
                value={String(settings.autoUpdateInterval)}
                options={intervalOptions(UPDATE_INTERVALS, settings.autoUpdateInterval)}
                onChange={(value) => update('autoUpdateInterval', Number(value))}
              />
            </SettingRow>
          </>
        ) : null}
      </SettingGroup>
    </div>
  )
}
