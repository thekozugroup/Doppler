import { afterEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { AppleProvider, YoutubeProvider } from '../lib/bridge/providers.ts'
import { beginOAuth, finishOAuth } from '../lib/bridge/oauth.ts'

const originalFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = originalFetch
})
test('Apple pagination reads all pages and rejects external next URLs', async () => {
  const urls: string[] = []
  globalThis.fetch = async (input) => {
    urls.push(String(input))
    return Response.json(
      urls.length === 1
        ? {
            data: [{ id: 'a', attributes: { name: 'First', canEdit: true } }],
            next: '/v1/me/library/playlists?offset=1',
          }
        : {
            data: [{ id: 'b', attributes: { name: 'Second', canEdit: false } }],
          },
    )
  }
  const provider = new AppleProvider({
    developerToken: 'test-developer',
    userToken: 'test-user',
    storefront: 'us',
  })
  assert.equal((await provider.listPlaylists()).length, 2)
  globalThis.fetch = async () =>
    Response.json({ data: [], next: 'https://untrusted.example/credentials' })
  await assert.rejects(provider.listPlaylists(), /Invalid Apple Music route/)
})
test('YouTube follows pagination and uses playlist entry IDs for deletion', async () => {
  const calls: { url: string; method?: string }[] = []
  globalThis.fetch = async (input, init) => {
    calls.push({ url: String(input), method: init?.method })
    if (init?.method === 'DELETE') return new Response(null, { status: 204 })
    const id = calls.length === 1 ? 'one' : 'two'
    return Response.json({
      items: [
        {
          id: `entry-${id}`,
          snippet: {
            title: `Artist - ${id}`,
            resourceId: { videoId: `video-${id}` },
            videoOwnerChannelTitle: 'Artist - Topic',
          },
        },
      ],
      ...(calls.length === 1 ? { nextPageToken: 'page-two' } : {}),
    })
  }
  const provider = new YoutubeProvider('test-access')
  const tracks = await provider.tracks('playlist')
  assert.equal(tracks.length, 2)
  assert.equal(tracks[1].title, 'two')
  await provider.remove('playlist', tracks[0])
  assert.match(calls[2].url, /id=entry-one/)
  assert.equal(calls[2].method, 'DELETE')
})
test('incomplete and unavailable snapshots fail instead of looking like empty playlists', async () => {
  const provider = new YoutubeProvider('test-access')
  globalThis.fetch = async () => Response.json({})
  await assert.rejects(
    provider.tracks('playlist'),
    /incomplete playlist snapshot/,
  )
  globalThis.fetch = async () =>
    Response.json({
      items: [
        {
          id: 'private',
          snippet: {
            title: 'Private video',
            resourceId: { videoId: 'private' },
          },
        },
      ],
    })
  await assert.rejects(provider.tracks('playlist'), /unavailable videos/)
})
test('provider errors never expose the response body or tokens', async () => {
  globalThis.fetch = async () =>
    new Response('private-token-and-account-data', { status: 403 })
  const provider = new YoutubeProvider('test-access')
  await assert.rejects(provider.listPlaylists(), (error) => {
    assert.match((error as Error).message, /Reconnect/)
    assert.doesNotMatch((error as Error).message, /private-token|test-access/)
    return true
  })
})
test('YouTube quota exhaustion is reported without asking the user to reconnect', async () => {
  globalThis.fetch = async () =>
    Response.json(
      {
        error: {
          message: 'private-provider-detail',
          errors: [{ reason: 'quotaExceeded' }],
        },
      },
      { status: 403 },
    )
  await assert.rejects(
    new YoutubeProvider('test-access').listPlaylists(),
    (error) => {
      assert.match((error as Error).message, /quota or rate limit/)
      assert.doesNotMatch((error as Error).message, /private-provider-detail/)
      return true
    },
  )
})
test('OAuth uses PKCE and rejects a different state before requesting tokens', async () => {
  process.env.GOOGLE_CLIENT_ID = 'test-client'
  process.env.GOOGLE_CLIENT_SECRET = 'test-secret'
  process.env.WEBUI_BASE_URL = 'http://localhost:3000'
  const flow = beginOAuth()
  const url = new URL(flow.url)
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256')
  assert.equal(
    url.searchParams.get('redirect_uri'),
    'http://localhost:3000/api/bridge/oauth/callback',
  )
  let called = false
  globalThis.fetch = async () => {
    called = true
    throw new Error('Unexpected request')
  }
  await assert.rejects(
    finishOAuth('code', 'wrong-state', flow.cookie),
    /session expired/,
  )
  assert.equal(called, false)
  delete process.env.GOOGLE_CLIENT_ID
  delete process.env.GOOGLE_CLIENT_SECRET
  delete process.env.WEBUI_BASE_URL
})
