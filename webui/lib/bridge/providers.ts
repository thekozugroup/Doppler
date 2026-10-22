import type { Credentials } from './storage.ts'
import { readCredentials, saveCredentials } from './storage.ts'
import type { Playlist, Provider, Track } from './types.ts'

export interface MusicProvider {
  listPlaylists(): Promise<Playlist[]>
  tracks(id: string): Promise<Track[]>
  search(track: Track): Promise<Track[]>
  add(playlistId: string, track: Track): Promise<void>
  remove(playlistId: string, track: Track): Promise<void>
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
  }
  playParams?: { catalogId?: string }
  relationships?: { catalog?: { data?: AppleItem[] } }
}
type ApplePage = { data?: AppleItem[]; next?: string }
async function requestJson<T>(url: string, init: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...init,
    cache: 'no-store',
    signal: AbortSignal.timeout(30_000),
  })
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
          'The music service API quota or rate limit was reached. Wait for it to reset, then check again. Reconnecting will not reset the limit.',
        )
      }
    }
    if (response.status === 401 || response.status === 403)
      throw new Error(
        'The music service refused access. Reconnect the account and check its permissions.',
      )
    if (response.status === 429)
      throw new Error(
        'The music service rate limit was reached. Try again later.',
      )
    throw new Error(
      `Music service request failed (${response.status}). No further changes were sent.`,
    )
  }
  if (response.status === 204) return {} as T
  try {
    return (await response.json()) as T
  } catch {
    throw new Error(
      'The music service returned an unreadable response. Try again later.',
    )
  }
}
function appleTrack(item: AppleItem): Track {
  const attributes = item.attributes || {}
  return {
    id: item.relationships?.catalog?.data?.[0]?.id || item.id,
    title: attributes.name || 'Unavailable track',
    artist: attributes.artistName || '',
    isrc: attributes.isrc,
    duration: attributes.durationInMillis
      ? attributes.durationInMillis / 1000
      : undefined,
  }
}
export class AppleProvider implements MusicProvider {
  constructor(privateCredentials: NonNullable<Credentials['apple']>) {
    this.credentials = privateCredentials
  }
  private credentials: NonNullable<Credentials['apple']>
  private async call<T>(route: string, init: RequestInit = {}): Promise<T> {
    if (!route.startsWith('/v1/')) throw new Error('Invalid Apple Music route')
    return requestJson(`https://api.music.apple.com${route}`, {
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
      throw new Error('Apple Music did not return an account storefront.')
    this.credentials.storefront = page.data[0].id
  }
  private async all(route: string): Promise<AppleItem[]> {
    const data: AppleItem[] = []
    const seen = new Set<string>()
    while (route) {
      if (seen.has(route))
        throw new Error('Apple Music returned an invalid pagination loop.')
      seen.add(route)
      const page = await this.call<ApplePage>(route)
      if (!Array.isArray(page.data))
        throw new Error(
          'Apple Music returned an incomplete playlist snapshot. No changes were sent.',
        )
      data.push(...page.data)
      route = page.next || ''
    }
    return data
  }
  async listPlaylists(): Promise<Playlist[]> {
    return (await this.all('/v1/me/library/playlists?limit=100')).map((p) => ({
      id: p.id,
      name: p.attributes?.name || 'Untitled playlist',
      editable: p.attributes?.canEdit === true,
      count: p.attributes?.trackCount,
    }))
  }
  async tracks(id: string): Promise<Track[]> {
    const items = await this.all(
      `/v1/me/library/playlists/${encodeURIComponent(id)}/tracks?limit=100&include=catalog`,
    )
    if (items.some((item) => !item.id || !item.attributes?.name))
      throw new Error(
        'Apple Music returned unavailable tracks. Resolve them before syncing.',
      )
    return items.map(appleTrack)
  }
  async search(track: Track): Promise<Track[]> {
    const store = encodeURIComponent(this.credentials.storefront)
    if (track.isrc) {
      const exact = await this.call<ApplePage>(
        `/v1/catalog/${store}/songs?filter[isrc]=${encodeURIComponent(track.isrc)}`,
      )
      if (exact.data?.length) return exact.data.map(appleTrack)
    }
    const page = await this.call<{ results?: { songs?: ApplePage } }>(
      `/v1/catalog/${store}/search?types=songs&limit=5&term=${encodeURIComponent(`${track.title} ${track.artist}`)}`,
    )
    return (page.results?.songs?.data || []).map(appleTrack)
  }
  async add(playlistId: string, track: Track): Promise<void> {
    await this.call(
      `/v1/me/library/playlists/${encodeURIComponent(playlistId)}/tracks`,
      {
        method: 'POST',
        body: JSON.stringify({ data: [{ id: track.id, type: 'songs' }] }),
      },
    )
  }
  async remove(): Promise<void> {
    throw new Error(
      'Apple Music’s public API cannot remove playlist tracks. Remove them in Apple Music, then refresh the preview.',
    )
  }
}
type YouTubeItem = {
  id: string
  snippet?: {
    title?: string
    channelTitle?: string
    videoOwnerChannelTitle?: string
    resourceId?: { videoId?: string }
  }
  contentDetails?: { itemCount?: number; videoId?: string }
}
type YouTubePage = { items?: YouTubeItem[]; nextPageToken?: string }
function youtubeTrack(item: YouTubeItem): Track {
  const title = item.snippet?.title || 'Unavailable track'
  // Do not invent an artist from arbitrary video titles. The review handles uncertainty.
  const split = title.match(/^(.+?)\s[-–—]\s(.+)$/)
  return {
    id:
      item.contentDetails?.videoId ||
      item.snippet?.resourceId?.videoId ||
      item.id,
    entryId: item.snippet?.resourceId ? item.id : undefined,
    title: split?.[2] || title,
    artist:
      split?.[1] ||
      (
        item.snippet?.videoOwnerChannelTitle ||
        item.snippet?.channelTitle ||
        ''
      ).replace(/ - Topic$/, ''),
  }
}
export async function refreshYoutube(): Promise<
  NonNullable<Credentials['youtube']>
> {
  const credentials = await readCredentials()
  const youtube = credentials.youtube
  if (!youtube) throw new Error('Connect YouTube Music first.')
  if (youtube.expiresAt > Date.now() + 60_000) return youtube
  if (
    !youtube.refreshToken ||
    !process.env.GOOGLE_CLIENT_ID ||
    !process.env.GOOGLE_CLIENT_SECRET
  )
    throw new Error(
      'Your YouTube Music session expired. Reconnect the account.',
    )
  const token = await requestJson<{ access_token: string; expires_in: number }>(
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
      'Google returned an invalid session refresh. Reconnect YouTube Music.',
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
  private call<T>(
    resource: string,
    params: Record<string, string>,
    init: RequestInit = {},
  ): Promise<T> {
    return requestJson(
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
  private async all(
    resource: string,
    params: Record<string, string>,
  ): Promise<YouTubeItem[]> {
    const items: YouTubeItem[] = []
    let token = ''
    const seen = new Set<string>()
    do {
      if (seen.has(token))
        throw new Error('YouTube returned an invalid pagination loop.')
      seen.add(token)
      const page = await this.call<YouTubePage>(resource, {
        ...params,
        maxResults: '50',
        ...(token ? { pageToken: token } : {}),
      })
      if (!Array.isArray(page.items))
        throw new Error(
          'YouTube returned an incomplete playlist snapshot. No changes were sent.',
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
    }))
  }
  async tracks(id: string): Promise<Track[]> {
    const items = await this.all('playlistItems', {
      part: 'snippet,contentDetails',
      playlistId: id,
    })
    // Refuse incomplete snapshots: unavailable videos must never trigger removals.
    if (
      items.some(
        (p) =>
          !p.snippet?.resourceId?.videoId ||
          ['Deleted video', 'Private video'].includes(p.snippet?.title || ''),
      )
    )
      throw new Error(
        'This playlist contains unavailable videos. Resolve them in YouTube before syncing.',
      )
    return items.map(youtubeTrack)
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
    return (page.items || [])
      .filter((p) => p.id.videoId)
      .map((p) => youtubeTrack({ id: p.id.videoId!, snippet: p.snippet }))
  }
  async add(playlistId: string, track: Track): Promise<void> {
    await this.call(
      'playlistItems',
      { part: 'snippet' },
      {
        method: 'POST',
        body: JSON.stringify({
          snippet: {
            playlistId,
            resourceId: { kind: 'youtube#video', videoId: track.id },
          },
        }),
      },
    )
  }
  async remove(_playlistId: string, track: Track): Promise<void> {
    if (!track.entryId)
      throw new Error('Missing YouTube playlist entry. Refresh the preview.')
    await this.call(
      'playlistItems',
      { id: track.entryId },
      { method: 'DELETE' },
    )
  }
}
export async function providerFor(provider: Provider): Promise<MusicProvider> {
  if (provider === 'youtube')
    return new YoutubeProvider((await refreshYoutube()).accessToken)
  const credentials = (await readCredentials()).apple
  if (!credentials) throw new Error('Connect Apple Music first.')
  return new AppleProvider(credentials)
}
