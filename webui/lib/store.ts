// Readers and writers for the state the daemon shares through /config, plus
// the mtime-cached m3u scanner the dashboard endpoints lean on. Everything
// here is filesystem-only; nothing may reach out to the network.
import fsp from 'fs/promises'
import path from 'path'
// Relative .ts imports (not '@/lib/...') so these modules also load under
// node --test's type stripping, which does not resolve tsconfig path aliases.
import {
  APPLE_COOKIES_FILE,
  COOKIES_FILE,
  HEARTBEAT_FILE,
  NAME_CACHE_FILE,
  PLAYLISTS_FILE,
  STATUS_FILE,
} from './paths.ts'
import { atomicWriteJson, atomicWriteText, readJson, withFileLock } from './fsx.ts'
import { canonicalKey, extractSlugName } from './apple-music.ts'
import { artworkUrl } from './bridge/artwork.ts'

export interface StatusEntry {
  status?: string
  name?: string
  playlistFile?: string
  songCount?: number
  availableCount?: number
  missingCount?: number
  durationSeconds?: number
  lastError?: string
  lastDownloaded?: string
  failedAt?: string
  startedAt?: string
  progress?: { current: number; total: number }
}

export interface NameCacheEntry {
  name?: string
  songCount?: number
  artwork?: string
}

export interface Heartbeat {
  ts?: number
  iso?: string
  pid?: number
  state?: string
  cycle?: number
  detail?: string
}

export async function readStatusMap(): Promise<Record<string, StatusEntry>> {
  const data = await readJson<unknown>(STATUS_FILE, {})
  if (data === null || typeof data !== 'object' || Array.isArray(data)) return {}
  const out: Record<string, StatusEntry> = {}
  for (const [url, entry] of Object.entries(data as Record<string, unknown>)) {
    if (entry && typeof entry === 'object' && !Array.isArray(entry)) out[url] = entry as StatusEntry
  }
  return out
}

export async function removeStatusEntry(url: string): Promise<void> {
  await withFileLock(STATUS_FILE, async () => {
    const data = await readStatusMap()
    if (url in data) {
      delete data[url]
      await atomicWriteJson(STATUS_FILE, data)
    }
  })
}

export async function readNameCache(): Promise<Record<string, NameCacheEntry>> {
  const raw = await readJson<unknown>(NAME_CACHE_FILE, {})
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const out: Record<string, NameCacheEntry> = {}
  for (const [url, value] of Object.entries(raw as Record<string, unknown>)) {
    // Legacy files stored a bare string per URL; upgrade on read like NameCache.
    if (typeof value === 'string') out[url] = { name: value }
    else if (value && typeof value === 'object' && !Array.isArray(value))
      out[url] = value as NameCacheEntry
  }
  return out
}

export async function writeNameCacheEntry(url: string, entry: NameCacheEntry): Promise<void> {
  await withFileLock(NAME_CACHE_FILE, async () => {
    const data = await readNameCache()
    const merged = { ...(data[url] || {}) }
    if (entry.name !== undefined) merged.name = entry.name
    if (entry.songCount !== undefined) merged.songCount = entry.songCount
    if (entry.artwork !== undefined) merged.artwork = entry.artwork
    data[url] = merged
    // 0600 to match NameCache.set_name: not secret, but it lives beside
    // cookies.txt and inherits the same posture.
    await atomicWriteJson(NAME_CACHE_FILE, data, 0o600)
  })
}

export async function readHeartbeat(): Promise<Heartbeat> {
  const data = await readJson<unknown>(HEARTBEAT_FILE, {})
  if (data === null || typeof data !== 'object' || Array.isArray(data)) return {}
  return data as Heartbeat
}

// Matches the doctor's "daemon" check: a heartbeat older than this means the
// loop is stuck or the container is down.
export const HEARTBEAT_STALE_SECONDS = 120

export function heartbeatAlive(beat: Heartbeat, now = Date.now()): boolean {
  const ts = Number(beat.ts)
  if (!Number.isFinite(ts) || ts <= 0) return false
  return now / 1000 - ts < HEARTBEAT_STALE_SECONDS
}

// --------------------------------------------------------------------------
// playlists.txt
// --------------------------------------------------------------------------

export async function readPlaylistUrls(): Promise<string[]> {
  let text: string
  try {
    text = await fsp.readFile(PLAYLISTS_FILE, 'utf-8')
  } catch {
    return []
  }
  const seen = new Set<string>()
  const urls: string[] = []
  for (const line of text.split('\n')) {
    const stripped = line.trim()
    if (!stripped || stripped.startsWith('#')) continue
    const key = canonicalKey(stripped)
    if (seen.has(key)) continue
    seen.add(key)
    urls.push(stripped)
  }
  return urls
}

export async function writePlaylistUrls(urls: string[]): Promise<void> {
  await withFileLock(PLAYLISTS_FILE, async () => {
    await writePlaylistUrlsLocked(urls)
  })
}

// Split out so add/remove can do read-check-write under one lock acquisition.
async function writePlaylistUrlsLocked(urls: string[]): Promise<void> {
  // Preserve the leading comment block so the header the file ships with is
  // not eaten the first time someone adds a playlist from the UI.
  const header: string[] = []
  try {
    const text = await fsp.readFile(PLAYLISTS_FILE, 'utf-8')
    for (const line of text.split('\n')) {
      if (line.trim().startsWith('#') || !line.trim()) header.push(line)
      else break
    }
  } catch {
    // no existing file, no header to keep
  }
  const body = [...header, ...urls].join('\n')
  await atomicWriteText(PLAYLISTS_FILE, body.replace(/\n+$/, '') + '\n')
}

export async function addPlaylistUrl(url: string): Promise<{ added: boolean; duplicate?: string }> {
  return withFileLock(PLAYLISTS_FILE, async () => {
    const urls = await readPlaylistUrls()
    const key = canonicalKey(url)
    const existing = urls.find((u) => canonicalKey(u) === key)
    if (existing) return { added: false, duplicate: existing }
    await writePlaylistUrlsLocked([...urls, url])
    return { added: true }
  })
}

export async function removePlaylistUrl(url: string): Promise<{ removed: string[] }> {
  return withFileLock(PLAYLISTS_FILE, async () => {
    const urls = await readPlaylistUrls()
    const key = canonicalKey(url)
    const removed = urls.filter((u) => u === url || canonicalKey(u) === key)
    if (!removed.length) return { removed: [] }
    await writePlaylistUrlsLocked(urls.filter((u) => !removed.includes(u)))
    return { removed }
  })
}

// --------------------------------------------------------------------------
// m3u scanner
// --------------------------------------------------------------------------

export interface M3uInfo {
  fileName: string
  songCount: number
  mtime: string | null
  displayName: string | null
}

interface M3uCacheSlot {
  stamp: string
  info: M3uInfo
}

// Keyed on absolute file path; validated per request against mtime + size so a
// poll only re-reads the files that actually changed since the last poll.
const m3uCache = new Map<string, M3uCacheSlot>()

export async function scanM3uDir(dir: string): Promise<M3uInfo[]> {
  let names: string[]
  try {
    names = await fsp.readdir(dir)
  } catch {
    return []
  }
  const m3uNames = names.filter((n) => n.endsWith('.m3u') || n.endsWith('.m3u8'))
  const live = new Set<string>()

  const infos = await Promise.all(
    m3uNames.map(async (fileName) => {
      const filePath = path.join(dir, fileName)
      live.add(filePath)
      const stat = await fsp.stat(filePath).catch(() => null)
      if (!stat || !stat.isFile()) return null
      const stamp = `${stat.mtimeMs}:${stat.size}`
      const cached = m3uCache.get(filePath)
      if (cached && cached.stamp === stamp) return cached.info

      const content = await fsp.readFile(filePath, 'utf-8').catch(() => '')
      const lines = content.split('\n').map((l) => l.trim())
      const songCount = lines.filter((l) => l && !l.startsWith('#')).length
      const playlistTag = lines.find((l) => l.toUpperCase().startsWith('#PLAYLIST:'))
      const info: M3uInfo = {
        fileName,
        songCount,
        mtime: stat.mtime.toISOString(),
        displayName: playlistTag ? playlistTag.slice('#PLAYLIST:'.length).trim() || null : null,
      }
      m3uCache.set(filePath, { stamp, info })
      return info
    }),
  )

  // Drop cache entries for files that vanished so the map cannot grow forever.
  for (const key of Array.from(m3uCache.keys())) {
    if (key.startsWith(dir + path.sep) && !live.has(key)) m3uCache.delete(key)
  }

  return infos.filter((i): i is M3uInfo => i !== null)
}

// --------------------------------------------------------------------------
// Cookies
// --------------------------------------------------------------------------

export interface CookieStatus {
  exists: boolean
  activeFile: string | null
  updatedAt: string | null
  soonestExpiry: string | null
  daysUntilExpiry: number | null
  expired: boolean
}

// The year 5138. A date in milliseconds or microseconds is beyond it.
const MAX_EPOCH_SECONDS = 1e11
// Port of doctor._soonest_expiry: earliest non-session expiry in a Netscape
// cookie jar, expressed in epoch seconds.
export function soonestExpiry(netscapeText: string): number | null {
  let soonest: number | null = null
  for (const line of netscapeText.split('\n')) {
    if (line.startsWith('#') || !line.trim()) continue
    const fields = line.split('\t')
    if (fields.length < 7) continue
    const expiry = Number(fields[4])
    if (!Number.isFinite(expiry)) continue
    // An export in other units than seconds says nothing.
    if (expiry <= 0 || expiry > MAX_EPOCH_SECONDS) continue
    soonest = soonest === null ? expiry : Math.min(soonest, expiry)
  }
  return soonest
}

export async function readCookieStatus(): Promise<CookieStatus> {
  // Same candidate order as doctor._check_cookies.
  for (const [file, label] of [
    [COOKIES_FILE, 'cookies.txt'],
    [APPLE_COOKIES_FILE, 'music.apple.com_cookies.txt'],
  ] as const) {
    const stat = await fsp.stat(file).catch(() => null)
    if (!stat || !stat.isFile() || stat.size === 0) continue
    const text = await fsp.readFile(file, 'utf-8').catch(() => '')
    const expiry = soonestExpiry(text)
    const days = expiry === null ? null : (expiry - Date.now() / 1000) / 86400
    return {
      exists: true,
      activeFile: label,
      updatedAt: stat.mtime.toISOString(),
      soonestExpiry: expiry === null ? null : new Date(expiry * 1000).toISOString(),
      daysUntilExpiry: days === null ? null : Math.floor(days),
      expired: days !== null && days < 0,
    }
  }
  return {
    exists: false,
    activeFile: null,
    updatedAt: null,
    soonestExpiry: null,
    daysUntilExpiry: null,
    expired: false,
  }
}

// --------------------------------------------------------------------------
// Dashboard snapshot pieces
// --------------------------------------------------------------------------

export const PLAYLIST_STATUSES = ['idle', 'running', 'complete', 'partial', 'failed'] as const
export type PlaylistStatus = (typeof PLAYLIST_STATUSES)[number]

/** The status file is written by the downloader, so its value is checked here, once. */
const asStatus = (value: string | undefined): PlaylistStatus =>
  PLAYLIST_STATUSES.find((status) => status === value) ?? 'idle'

export interface PlaylistView {
  url: string
  name: string
  status: PlaylistStatus
  songCount: number
  availableCount: number | null
  missingCount: number | null
  lastDownloaded: string | null
  startedAt: string | null
  failedAt: string | null
  lastError: string
  progress: { current: number; total: number } | null
  playlistFile: string | null
  artwork: string | null
}

// Characters a filename cannot hold are stored on disk as fullwidth lookalikes
// (see downloader/gamdl_sync/naming.py). The cached title keeps the originals,
// so a direct comparison never matches for exactly the special-character
// playlists this project exists to handle.
const LOOKALIKE_TO_ASCII: Record<string, string> = {
  '＼': '\\',
  '／': '/',
  '：': ':',
  '＊': '*',
  '？': '?',
  '＂': '"',
  '＜': '<',
  '＞': '>',
  '｜': '|',
  '；': ';',
}

/**
 * Fold a name to a form where an on-disk stem and a raw Apple title compare
 * equal. Uses full Unicode case folding, not toLowerCase — 'STRASSE' and
 * 'straße' are the same file on macOS, and toLowerCase() says they differ.
 */
function foldForMatch(value: string): string {
  const unmapped = Array.from(value.normalize('NFC'))
    .map((ch) => LOOKALIKE_TO_ASCII[ch] ?? ch)
    .join('')
  // toLocaleLowerCase on an already-uppercased string approximates casefold
  // closely enough for filename comparison, and handles ß via NFKC.
  return unmapped.normalize('NFKC').toLocaleLowerCase().replace(/\s+/g, ' ').trim()
}

/** The playlist file on disk that belongs to a playlist, by recorded path or by name. */
function matchM3u(entry: StatusEntry, name: string, m3uInfos: M3uInfo[]): M3uInfo | null {
  const statusFileBase = (entry.playlistFile || '').split('/').pop() || ''
  return (
    (statusFileBase && m3uInfos.find((m) => m.fileName === statusFileBase)) ||
    m3uInfos.find((m) => foldForMatch(m.fileName.replace(/\.m3u8?$/, '')) === foldForMatch(name)) ||
    null
  )
}

export interface FileTrack {
  title: string
  artist: string
  /** Seconds, when the playlist file records it. */
  duration?: number
}

/** The tracks an extended M3U lists, in order. Exported for tests. */
export function parseM3uTracks(content: string): FileTrack[] {
  const tracks: FileTrack[] = []
  let info: { duration?: number; display: string } | null = null
  for (const raw of content.replace(/^\uFEFF/, '').split('\n')) {
    const line = raw.trim()
    if (!line) continue
    const extinf = line.match(/^#EXTINF:(-?\d+)?[^,]*,(.*)$/i)
    if (extinf) {
      const seconds = Number(extinf[1])
      info = { duration: seconds > 0 ? seconds : undefined, display: extinf[2].trim() }
      continue
    }
    if (line.startsWith('#')) continue
    // Without a description, the file name is all there is.
    const display =
      info?.display ||
      (line.split(/[\\/]/).pop() || line)
        .replace(/\.[A-Za-z0-9]{2,5}$/, '')
        .replace(/^\d+[ .-]+/, '')
    // The downloader writes "Artist - Title".
    const split = display.match(/^(.+?) - (.+)$/)
    tracks.push({
      title: split?.[2] || display,
      artist: split?.[1] || '',
      ...(info?.duration ? { duration: info.duration } : {}),
    })
    info = null
  }
  return tracks
}

/** The tracks in a downloaded playlist's file, or null when it has no file yet. */
export async function readPlaylistTracks(
  playlistM3uDir: string,
  url: string,
): Promise<FileTrack[] | null> {
  const [statusMap, nameCache, m3uInfos] = await Promise.all([
    readStatusMap(),
    readNameCache(),
    scanM3uDir(playlistM3uDir),
  ])
  const entry = statusMap[url] || {}
  const name = entry.name || nameCache[url]?.name || extractSlugName(url)
  const matched = matchM3u(entry, name, m3uInfos)
  if (!matched) return null
  // The name comes from a directory listing, so it cannot point outside the folder.
  const content = await fsp
    .readFile(path.join(playlistM3uDir, matched.fileName), 'utf-8')
    .catch(() => null)
  return content === null ? null : parseM3uTracks(content)
}

export async function buildPlaylistViews(playlistM3uDir: string): Promise<PlaylistView[]> {
  const [urls, statusMap, nameCache, m3uInfos] = await Promise.all([
    readPlaylistUrls(),
    readStatusMap(),
    readNameCache(),
    scanM3uDir(playlistM3uDir),
  ])

  return urls.map((url) => {
    const entry = statusMap[url] || {}
    const cache = nameCache[url] || {}
    const name = entry.name || cache.name || extractSlugName(url)

    const matched = matchM3u(entry, name, m3uInfos)

    return {
      url,
      name,
      status: asStatus(entry.status),
      songCount: Number(entry.songCount ?? cache.songCount ?? matched?.songCount ?? 0),
      availableCount: entry.availableCount ?? null,
      missingCount: entry.missingCount ?? null,
      lastDownloaded: entry.lastDownloaded || matched?.mtime || null,
      startedAt: entry.startedAt || null,
      failedAt: entry.failedAt || null,
      lastError: entry.lastError || '',
      progress: entry.progress || null,
      playlistFile: entry.playlistFile || null,
      artwork: artworkUrl(cache.artwork, 320) || null,
    }
  })
}
