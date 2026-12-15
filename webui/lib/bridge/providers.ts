import { artworkUrl } from './artwork.ts'
import { unreachable } from './errors.ts'
import type { Credentials } from './storage.ts'
import { readCredentials, saveCredentials } from './storage.ts'
import type { Playlist, Provider, Track } from './types.ts'

export interface MusicProvider {
  listPlaylists(): Promise<Playlist[]>
  tracks(id: string): Promise<Track[]>
  search(track: Track): Promise<Track[]>
  /** `position` is honoured where the service allows it; otherwise the track is appended. */
  add(playlistId: string, track: Track, position?: number): Promise<void>
  remove(playlistId: string, track: Track): Promise<void>
  /** False where the service's API cannot remove playlist entries. */
  readonly canRemove: boolean
}
type AppleItem = {
  id: string
  attributes?: {
    name?: string
    artistName?: string
    isrc?: string
    durationInMillis?: number
    canEdit?: boolean
    trackCount?: number
    albumName?: string
    releaseDate?: string
    artwork?: { url?: string }
    playParams?: { globalId?: string }
  }
  relationships?: { catalog?: { data?: AppleItem[] } }
}
type ApplePage = { data?: AppleItem[]; next?: string }
/** `service` is the name used in messages, so an error says which side failed. */
async function requestJson<T>(service: string, url: string, init: RequestInit): Promise<T> {
  let response: Response
  try {
    response = await fetch(url, {
      ...init,
      cache: 'no-store',
      signal: AbortSignal.timeout(30_000),
    })
  } catch (error) {
    throw unreachable(error, service)
  }
  if (!response.ok) {
    // Provider responses can echo access tokens or account data; do not relay them.
    if (response.status === 403) {
      const body = (await response.json().catch(() => null)) as {
        error?: { errors?: Array<{ reason?: string }> }
      } | null
      const reasons = Array.isArray(body?.error?.errors)
        ? body.error.errors.map((item) => item?.reason)
        : []
      if (
        reasons.some((reason) =>
          [
            'quotaExceeded',
            'dailyLimitExceeded',
            'rateLimitExceeded',
            'userRateLimitExceeded',
          ].includes(reason || ''),
        )
      ) {
        throw new Error(
          `${service}’s daily request limit was reached. Wait for it to reset, then select Check now. Reconnecting does not reset the limit.`,
        )
      }
    }
    if (response.status === 401 || response.status === 403)
      throw new Error(
        `${service} refused access. Disconnect and reconnect it in Settings, and allow the playlist permissions it asks for.`,
      )
    if (response.status === 429)
      throw new Error(
        `${service} is receiving too many requests. Wait a few minutes, then select Check now.`,
      )
    throw new Error(
      `${service} answered with an error (${response.status}). No further changes were sent. Select Check now again later.`,
    )
  }
  if (response.status === 204) return {} as T
  try {
    return (await response.json()) as T
  } catch {
    throw new Error(
      `${service} sent an answer that could not be read. Select Check now again later.`,
    )
  }
}
function appleTrack(item: AppleItem, entry = false): Track {
  // A library entry carries the user's copy; the catalog relationship carries
  // the release facts (ISRC, album, date). Prefer the catalog where present.
  const catalog = item.relationships?.catalog?.data?.[0]
  const library = item.attributes || {}
  const attributes = { ...library, ...(catalog?.attributes || {}) }
  const track: Track = {
    id: catalog?.id || item.id,
    title: attributes.name || 'Unavailable track',
    artist: attributes.artistName || '',
    isrc: attributes.isrc,
    duration: attributes.durationInMillis ? attributes.durationInMillis / 1000 : undefined,
    album: attributes.albumName,
    releaseDate: attributes.releaseDate,
    artwork: artworkUrl(attributes.artwork?.url),
  }
  if (entry) track.entryId = item.id
  return track
}
const slug = (name: string) =>
  name
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'playlist'
export class AppleProvider implements MusicProvider {
  constructor(privateCredentials: NonNullable<Credentials['apple']>) {
    this.credentials = privateCredentials
  }
  private credentials: NonNullable<Credentials['apple']>
  readonly canRemove = false
  private async call<T>(route: string, init: RequestInit = {}): Promise<T> {
    if (!route.startsWith('/v1/')) throw new Error('That Apple Music request is not allowed.')
    return requestJson('Apple Music', `https://api.music.apple.com${route}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${this.credentials.developerToken}`,
        'Music-User-Token': this.credentials.userToken,
        'Content-Type': 'application/json',
      },
    })
  }
  async verify(): Promise<void> {
    const page = await this.call<ApplePage>('/v1/me/storefront')
    if (!page.data?.[0]?.id)
      throw new Error(
        'Apple Music did not say which country this account belongs to. Check that the account has an active subscription, then reconnect.',
      )
    this.credentials.storefront = page.data[0].id
  }
  private async all(route: string): Promise<AppleItem[]> {
    const data: AppleItem[] = []
    const seen = new Set<string>()
    while (route) {
      if (seen.has(route))
        throw new Error(
          'Apple Music sent the same page of results twice, so the list could not be read. Select Check now again later.',
        )
      seen.add(route)
      const page = await this.call<ApplePage>(route)
      if (!Array.isArray(page.data))
        throw new Error(
          'Apple Music sent an incomplete playlist. No changes were sent. Select Check now again later.',
        )
      data.push(...page.data)
      route = page.next || ''
    }
    return data
  }
  async listPlaylists(): Promise<Playlist[]> {
    const store = this.credentials.storefront
    return (await this.all('/v1/me/library/playlists?limit=100')).map((p) => {
      const name = p.attributes?.name || 'Untitled playlist'
      const shared = p.attributes?.playParams?.globalId
      return {
        id: p.id,
        name,
        editable: p.attributes?.canEdit === true,
        count: p.attributes?.trackCount,
        artwork: artworkUrl(p.attributes?.artwork?.url, 320),
        // A shared playlist has a catalog address; a private one is reachable
        // only through the library path, which needs the downloader's cookies.
        url:
          shared && /^pl\.[A-Za-z0-9._-]+$/.test(shared)
            ? `https://music.apple.com/${store}/playlist/${slug(name)}/${shared}`
            : /^p\.[A-Za-z0-9]+$/.test(p.id)
              ? `https://music.apple.com/library/playlist/${p.id}`
              : undefined,
      }
    })
  }
  async tracks(id: string): Promise<Track[]> {
    const items = await this.all(
      `/v1/me/library/playlists/${encodeURIComponent(id)}/tracks?limit=100&include=catalog`,
    )
    if (items.some((item) => !item.id))
      throw new Error(
        'Apple Music sent an incomplete playlist. No changes were sent. Select Check now again later.',
      )
    // An entry without a name is one Apple withdrew. It is reported, never
    // dropped: a silently shorter snapshot would look like a removal.
    return items.map((item) => ({
      ...appleTrack(item, true),
      ...(item.attributes?.name ? {} : { unavailable: true }),
    }))
  }
  async search(track: Track): Promise<Track[]> {
    const store = encodeURIComponent(this.credentials.storefront)
    if (track.isrc) {
      const exact = await this.call<ApplePage>(
        `/v1/catalog/${store}/songs?filter[isrc]=${encodeURIComponent(track.isrc)}`,
      )
      if (exact.data?.length) return exact.data.map((item) => appleTrack(item))
    }
    const page = await this.call<{ results?: { songs?: ApplePage } }>(
      `/v1/catalog/${store}/search?types=songs&limit=10&term=${encodeURIComponent(`${track.title} ${track.artist}`)}`,
    )
    return (page.results?.songs?.data || []).map((item) => appleTrack(item))
  }
  async add(playlistId: string, track: Track): Promise<void> {
    await this.call(`/v1/me/library/playlists/${encodeURIComponent(playlistId)}/tracks`, {
      method: 'POST',
      body: JSON.stringify({ data: [{ id: track.id, type: 'songs' }] }),
    })
  }
  async remove(): Promise<void> {
    throw new Error(
      'Apple Music does not let apps remove playlist tracks. Remove them in Apple Music, then select Check now.',
    )
  }
}
type YouTubeItem = {
  id: string
  snippet?: {
    title?: string
    description?: string
    channelTitle?: string
    videoOwnerChannelTitle?: string
    resourceId?: { videoId?: string }
    thumbnails?: Record<string, { url?: string } | undefined>
  }
  contentDetails?: { itemCount?: number; videoId?: string; duration?: string }
}
/**
 * YouTube's label-supplied "art tracks" describe themselves in a fixed layout:
 *
 *   Provided to YouTube by <label>
 *   <title> · <artist> · <artist>
 *   <album>
 *   ℗ <year> <label>
 *   Released on: <date>
 *
 * It is the only place the Data API exposes an album or release date.
 */
export function parseArtTrack(
  description: string,
): Pick<Track, 'title' | 'artist' | 'album' | 'releaseDate'> | null {
  if (!/^Provided to YouTube by /.test(description)) return null
  const blocks = description
    .split(/\n\s*\n/)
    .map((block) => block.trim())
    .filter(Boolean)
  const [title, ...artists] = (blocks[1] || '').split(' · ')
  if (!title || !artists.length) return null
  const released = description.match(/^Released on: (\d{4}(?:-\d{2}-\d{2})?)/m)?.[1]
  const published = description.match(/^℗ (\d{4})\b/m)?.[1]
  const album = blocks[2] && !/^(℗|Released on:)/.test(blocks[2]) ? blocks[2] : undefined
  return {
    title: title.trim(),
    artist: artists.map((name) => name.trim()).join(', '),
    album,
    releaseDate: released || published,
  }
}
function isoSeconds(value?: string): number | undefined {
  const match = value?.match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/)
  if (!match) return undefined
  return Number(match[1] || 0) * 3600 + Number(match[2] || 0) * 60 + Number(match[3] || 0)
}
type YouTubePage = { items?: YouTubeItem[]; nextPageToken?: string }
const youtubeArtwork = (item: YouTubeItem) =>
  artworkUrl((item.snippet?.thumbnails?.medium || item.snippet?.thumbnails?.default)?.url)
function youtubeTrack(item: YouTubeItem): Track {
  const title = item.snippet?.title || 'Unavailable track'
  // Do not invent an artist from arbitrary video titles. The review handles uncertainty.
  const split = title.match(/^(.+?)\s[-–—]\s(.+)$/)
  return {
    id: item.contentDetails?.videoId || item.snippet?.resourceId?.videoId || item.id,
    entryId: item.snippet?.resourceId ? item.id : undefined,
    title: split?.[2] || title,
    artist:
      split?.[1] ||
      (item.snippet?.videoOwnerChannelTitle || item.snippet?.channelTitle || '').replace(
        / - Topic$/,
        '',
      ),
    artwork: youtubeArtwork(item),
  }
}
export async function refreshYoutube(): Promise<NonNullable<Credentials['youtube']>> {
  const credentials = await readCredentials()
  const youtube = credentials.youtube
  if (!youtube) throw new Error('Connect YouTube Music first.')
  if (youtube.expiresAt > Date.now() + 60_000) return youtube
  if (!youtube.refreshToken || !process.env.GOOGLE_CLIENT_ID || !process.env.GOOGLE_CLIENT_SECRET)
    throw new Error('The YouTube Music session expired. Disconnect and reconnect YouTube Music.')
  const token = await requestJson<{ access_token: string; expires_in: number }>(
    'YouTube Music',
    'https://oauth2.googleapis.com/token',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: process.env.GOOGLE_CLIENT_ID,
        client_secret: process.env.GOOGLE_CLIENT_SECRET,
        refresh_token: youtube.refreshToken,
        grant_type: 'refresh_token',
      }),
    },
  )
  if (
    !token ||
    typeof token.access_token !== 'string' ||
    !token.access_token ||
    !Number.isFinite(token.expires_in) ||
    token.expires_in <= 0
  ) {
    throw new Error(
      'Google did not renew the YouTube Music session. Disconnect and reconnect YouTube Music.',
    )
  }
  credentials.youtube = {
    ...youtube,
    accessToken: token.access_token,
    expiresAt: Date.now() + token.expires_in * 1000,
  }
  await saveCredentials(credentials)
  return credentials.youtube
}
export class YoutubeProvider implements MusicProvider {
  constructor(accessToken: string) {
    this.accessToken = accessToken
  }
  private accessToken: string
  readonly canRemove = true
  /** Fill in duration, album and release date. One quota unit per 50 videos. */
  private async enrich(tracks: Track[]): Promise<Track[]> {
    const ids = [...new Set(tracks.filter((t) => !t.unavailable).map((t) => t.id))]
    const details = new Map<string, YouTubeItem>()
    for (let offset = 0; offset < ids.length; offset += 50) {
      const page = await this.call<YouTubePage>('videos', {
        part: 'snippet,contentDetails',
        id: ids.slice(offset, offset + 50).join(','),
        maxResults: '50',
      })
      for (const item of page.items || []) details.set(item.id, item)
    }
    return tracks.map((track) => {
      const video = details.get(track.id)
      if (!video) return track
      const art = parseArtTrack(video.snippet?.description || '')
      return {
        ...track,
        ...(art || {}),
        duration: isoSeconds(video.contentDetails?.duration) ?? track.duration,
      }
    })
  }
  private call<T>(
    resource: string,
    params: Record<string, string>,
    init: RequestInit = {},
  ): Promise<T> {
    return requestJson(
      'YouTube Music',
      `https://www.googleapis.com/youtube/v3/${resource}?${new URLSearchParams(params)}`,
      {
        ...init,
        headers: {
          Authorization: `Bearer ${this.accessToken}`,
          'Content-Type': 'application/json',
        },
      },
    )
  }
  private async all(resource: string, params: Record<string, string>): Promise<YouTubeItem[]> {
    const items: YouTubeItem[] = []
    let token = ''
    const seen = new Set<string>()
    do {
      if (seen.has(token))
        throw new Error(
          'YouTube Music sent the same page of results twice, so the list could not be read. Select Check now again later.',
        )
      seen.add(token)
      const page = await this.call<YouTubePage>(resource, {
        ...params,
        maxResults: '50',
        ...(token ? { pageToken: token } : {}),
      })
      if (!Array.isArray(page.items))
        throw new Error(
          'YouTube Music sent an incomplete playlist. No changes were sent. Select Check now again later.',
        )
      items.push(...page.items)
      token = page.nextPageToken || ''
    } while (token)
    return items
  }
  async listPlaylists(): Promise<Playlist[]> {
    return (
      await this.all('playlists', {
        part: 'snippet,contentDetails',
        mine: 'true',
      })
    ).map((p) => ({
      id: p.id,
      name: p.snippet?.title || 'Untitled playlist',
      editable: true,
      count: p.contentDetails?.itemCount,
      artwork: youtubeArtwork(p),
    }))
  }
  async tracks(id: string): Promise<Track[]> {
    const items = await this.all('playlistItems', {
      part: 'snippet,contentDetails',
      playlistId: id,
    })
    // Deleted and private videos stay in the snapshot, flagged. The engine
    // reports them and never lets one stand in for a removal.
    return this.enrich(
      items.map((item) => ({
        ...youtubeTrack(item),
        entryId: item.id,
        ...(!item.snippet?.resourceId?.videoId ||
        ['Deleted video', 'Private video'].includes(item.snippet?.title || '')
          ? { unavailable: true }
          : {}),
      })),
    )
  }
  async search(track: Track): Promise<Track[]> {
    const page = await this.call<{
      items?: Array<{
        id: { videoId?: string }
        snippet?: YouTubeItem['snippet']
      }>
    }>('search', {
      part: 'snippet',
      type: 'video',
      videoCategoryId: '10',
      maxResults: '5',
      q: `${track.artist} ${track.title}`,
    })
    return this.enrich(
      (page.items || [])
        .filter((p) => p.id.videoId)
        .map((p) => youtubeTrack({ id: p.id.videoId!, snippet: p.snippet })),
    )
  }
  async add(playlistId: string, track: Track, position?: number): Promise<void> {
    await this.call(
      'playlistItems',
      { part: 'snippet' },
      {
        method: 'POST',
        body: JSON.stringify({
          snippet: {
            playlistId,
            resourceId: { kind: 'youtube#video', videoId: track.id },
            ...(position === undefined ? {} : { position }),
          },
        }),
      },
    )
  }
  async remove(_playlistId: string, track: Track): Promise<void> {
    if (!track.entryId)
      throw new Error(
        'That entry is no longer in the YouTube Music playlist. Select Check now to see the current list.',
      )
    await this.call('playlistItems', { id: track.entryId }, { method: 'DELETE' })
  }
}
export async function providerFor(provider: Provider): Promise<MusicProvider> {
  if (provider === 'youtube') return new YoutubeProvider((await refreshYoutube()).accessToken)
  const credentials = (await readCredentials()).apple
  if (!credentials) throw new Error('Connect Apple Music first.')
  return new AppleProvider(credentials)
}
