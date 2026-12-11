'use client'

import * as React from 'react'
import { toast } from 'sonner'

import { Spinner } from '@/components/icons'
import { PageHeader } from '@/components/page-header'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import {
  NumberField,
  SegmentedControl,
  SettingGroup,
  SettingRow,
  SettingSwitch,
} from '@/components/setting-row'
import { api, ApiError, type Settings } from '@/lib/api'
import { formatInterval } from '@/lib/format'

const CODECS = [
  { value: 'aac-legacy', label: 'AAC', hint: 'Default. 256 kbps, works without a device file.' },
  { value: 'aac-he', label: 'AAC-HE', hint: 'Smaller files, lower quality.' },
  { value: 'alac', label: 'Lossless', hint: 'ALAC. Requires a Widevine .wvd device file.' },
  { value: 'atmos', label: 'Atmos', hint: 'Spatial audio. Requires a .wvd device file.' },
] as const

const INTERVALS = [900, 1800, 3600, 7200, 21600, 86400]
const UPDATE_INTERVALS = [21600, 43200, 86400, 604800]

/** Preset choices, plus the stored value when it is not one of them, so it is never hidden. */
function intervalOptions(presets: number[], current: number) {
  const values = presets.includes(current) ? presets : [...presets, current].sort((a, b) => a - b)
  return values.map((seconds) => ({ value: String(seconds), label: formatInterval(seconds) }))
}

export function SettingsPage() {
  const [settings, setSettings] = React.useState<Settings | null>(null)
  const [loadFailed, setLoadFailed] = React.useState(false)
  const [saving, setSaving] = React.useState(false)
  const [dirty, setDirty] = React.useState(false)

  const load = React.useCallback(async () => {
    try {
      setSettings(await api.settings())
      setLoadFailed(false)
      setDirty(false)
    } catch (err) {
      // Critically, `settings` stays null. v1 fell back to hard-coded defaults
      // here, so pressing Save after a failed load overwrote the user's real
      // configuration with values they had never chosen.
      setLoadFailed(true)
      toast.error('Could not load settings', {
        description: err instanceof ApiError ? err.message : undefined,
      })
    }
  }, [])

  React.useEffect(() => {
    void load()
  }, [load])

  // Warn before losing edits to a browser navigation.
  React.useEffect(() => {
    if (!dirty) return
    const handler = (event: BeforeUnloadEvent) => event.preventDefault()
    window.addEventListener('beforeunload', handler)
    return () => window.removeEventListener('beforeunload', handler)
  }, [dirty])

  const update = <K extends keyof Settings>(key: K, value: Settings[K]) => {
    setSettings((previous) => (previous ? { ...previous, [key]: value } : previous))
    setDirty(true)
  }

  const save = async () => {
    if (!settings) return
    setSaving(true)
    try {
      // The route answers with the stored settings flat, not wrapped. Show them:
      // it clamps and normalises, and a silent difference between the form and
      // reality is how people end up debugging the wrong thing.
      const { reloadRequested, ...saved } = await api.saveSettings(settings)
      setSettings(saved)
      setDirty(false)
      toast.success('Settings saved', {
        description: reloadRequested
          ? 'The downloader picked them up.'
          : 'The downloader will pick them up on its next cycle.',
      })
    } catch (err) {
      toast.error('Could not save settings', {
        description: err instanceof ApiError ? err.message : undefined,
      })
    } finally {
      setSaving(false)
    }
  }

  if (loadFailed) {
    return (
      <div className="page">
        <PageHeader title="Settings" />
        <div className="empty-state" role="alert">
          <p className="empty-title">Settings could not be loaded</p>
          <p>
            Nothing has been changed. Saving is turned off until the current settings can be read,
            so an outage cannot overwrite your setup.
          </p>
          <Button variant="secondary" onClick={() => void load()}>
            Try again
          </Button>
        </div>
      </div>
    )
  }

  if (!settings) {
    return (
      <div className="page">
        <PageHeader title="Settings" />
        <p className="sr-only" role="status">
          Loading settings
        </p>
        {Array.from({ length: 3 }, (_, i) => (
          <Skeleton key={i} className="h-56 rounded-xl" />
        ))}
      </div>
    )
  }

  return (
    <div className="page">
      <PageHeader title="Settings" />

      <SettingGroup
        title="Schedule"
        description="How often the downloader checks your playlists for changes."
      >
        <SettingRow
          label="Check for changes every"
          description="Shorter intervals notice changes sooner. They do not download more."
        >
          <SegmentedControl
            label="Check for changes every"
            value={String(settings.frequency)}
            options={intervalOptions(INTERVALS, settings.frequency)}
            onChange={(value) => update('frequency', Number(value))}
          />
        </SettingRow>

        <SettingRow
          htmlFor="concurrency-field"
          label="Playlists at a time"
          description="Raising this syncs faster but makes more parallel requests to Apple. Leave at 1 unless you have many playlists."
        >
          <NumberField
            id="concurrency-field"
            value={settings.concurrency}
            min={1}
            max={8}
            onCommit={(value) => update('concurrency', value)}
          />
        </SettingRow>
      </SettingGroup>

      <SettingGroup title="Audio" description="What gets downloaded, and in what quality.">
        <SettingRow
          label="Quality"
          description="Lossless and Atmos need a Widevine device file at /config/device.wvd. Without one, tracks fall back to AAC automatically."
        >
          <SegmentedControl
            label="Audio quality"
            value={settings.songCodec}
            options={CODECS.map((c) => ({ value: c.value, label: c.label, hint: c.hint }))}
            onChange={(value) => update('songCodec', value)}
          />
        </SettingRow>

        <SettingRow
          label="Download engine"
          description="N_m3u8DL-RE is faster and more reliable. Switch to yt-dlp only if it is failing."
        >
          <SegmentedControl
            label="Download engine"
            value={settings.downloadMode}
            options={[
              { value: 'nm3u8dlre', label: 'N_m3u8DL-RE' },
              { value: 'ytdlp', label: 'yt-dlp' },
            ]}
            onChange={(value) => update('downloadMode', value)}
          />
        </SettingRow>

        <SettingSwitch
          label="Download synced lyrics"
          description="Saves a .lrc file alongside each track."
          checked={settings.downloadLyrics}
          onChange={(value) => update('downloadLyrics', value)}
        />

        {settings.downloadLyrics ? (
          <SettingRow label="Lyrics format" description="LRC works in most players.">
            <SegmentedControl
              label="Lyrics format"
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
          label="Save cover art as a separate file"
          description="Artwork is embedded in the audio file either way. This adds a standalone image next to it."
          checked={settings.saveCover}
          onChange={(value) => update('saveCover', value)}
        />

        <SettingSwitch
          label="Re-download existing files"
          description="Off means already-downloaded tracks are skipped, which is what you want for a scheduled sync."
          checked={settings.overwrite}
          onChange={(value) => update('overwrite', value)}
        />
      </SettingGroup>

      <SettingGroup
        title="Files and folders"
        description="Paths are inside the container. They map to the host through the volumes in compose.yaml."
      >
        <SettingRow label="Music library" htmlFor="output-location" stacked>
          <Input
            id="output-location"
            value={settings.outputLocation}
            onChange={(event) => {
              const next = event.target.value
              // The playlist folder normally lives inside the library. Keep it
              // following along unless it has been pointed somewhere else.
              const wasDefault =
                settings.playlistM3uDir === `${settings.outputLocation.replace(/\/$/, '')}/playlists`
              setSettings({
                ...settings,
                outputLocation: next,
                playlistM3uDir: wasDefault
                  ? `${next.replace(/\/$/, '')}/playlists`
                  : settings.playlistM3uDir,
              })
              setDirty(true)
            }}
            className="font-mono"
            spellCheck={false}
          />
        </SettingRow>

        <SettingRow
          label="Playlist folder"
          description="Where the .m3u8 files are written."
          htmlFor="playlist-dir"
          stacked
        >
          <Input
            id="playlist-dir"
            value={settings.playlistM3uDir}
            onChange={(event) => update('playlistM3uDir', event.target.value)}
            className="font-mono"
            spellCheck={false}
          />
        </SettingRow>

        <SettingRow
          label="Album folder pattern"
          description="Available fields: {album_artist}, {album}, {artist}, {date}."
          htmlFor="album-folder"
          stacked
        >
          <Input
            id="album-folder"
            value={settings.albumFolderTemplate}
            onChange={(event) => update('albumFolderTemplate', event.target.value)}
            className="font-mono"
            spellCheck={false}
          />
        </SettingRow>

        <SettingRow
          label="Track file pattern"
          description="Available fields: {track}, {title}, {artist}, {disc}."
          htmlFor="track-file"
          stacked
        >
          <Input
            id="track-file"
            value={settings.singleDiscFileTemplate}
            onChange={(event) => update('singleDiscFileTemplate', event.target.value)}
            className="font-mono"
            spellCheck={false}
          />
        </SettingRow>

        <SettingSwitch
          label="Remove missing tracks from playlist files"
          description="Tracks that could not be downloaded are left out of the .m3u8, so players never show dead entries."
          checked={settings.prunePlaylistEntries}
          onChange={(value) => update('prunePlaylistEntries', value)}
        />

        <SettingSwitch
          label="ASCII-only filenames"
          description="Strips emoji and accents from filenames. Only needed for legacy SMB or exFAT shares that mishandle UTF-8."
          checked={settings.safeFilenames}
          onChange={(value) => update('safeFilenames', value)}
        />
      </SettingGroup>

      <SettingGroup
        title="Updates"
        description="Apple changes its web player often, so keeping the tools current is what keeps downloads working."
      >
        <SettingSwitch
          label="Keep tools updated"
          description="Checks for new gamdl and N_m3u8DL-RE releases on a schedule."
          checked={settings.autoUpdate}
          onChange={(value) => update('autoUpdate', value)}
        />

        {settings.autoUpdate ? (
          <>
            <SettingSwitch
              label="Update gamdl automatically"
              description="A failed upgrade rolls back to the previous version automatically."
              checked={settings.autoUpdateGamdl}
              onChange={(value) => update('autoUpdateGamdl', value)}
            />
            <SettingRow label="Check for updates every">
              <SegmentedControl
                label="Check for updates every"
                value={String(settings.autoUpdateInterval)}
                options={intervalOptions(UPDATE_INTERVALS, settings.autoUpdateInterval)}
                onChange={(value) => update('autoUpdateInterval', Number(value))}
              />
            </SettingRow>
          </>
        ) : null}
      </SettingGroup>

      {/*
        The save bar follows you down the page, so a change made near the top
        never needs a scroll to save. On a phone it sits above the tab bar.
      */}
      <div className="sticky bottom-[calc(3.5rem+env(safe-area-inset-bottom))] z-20 -mx-4 border-t bg-background px-4 py-3 md:bottom-0 lg:-mx-8 lg:px-8">
        <div className="flex items-center justify-between gap-3">
          <p aria-live="polite" className="text-footnote text-muted-foreground">
            {dirty ? 'You have unsaved changes' : 'No unsaved changes'}
          </p>
          <div className="flex items-center gap-2">
            <Button variant="ghost" onClick={() => void load()} disabled={!dirty || saving}>
              Discard changes
            </Button>
            <Button onClick={save} disabled={!dirty || saving}>
              {saving ? <Spinner /> : null}
              Save changes
            </Button>
          </div>
        </div>
      </div>
    </div>
  )
}
