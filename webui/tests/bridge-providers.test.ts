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
  await assert.rejects(provider.listPlaylists(), /That Apple Music request is not allowed/)
})
test('an empty Apple playlist is not taken for a deleted one', async () => {
  const provider = new AppleProvider({
    developerToken: 'test-developer',
    userToken: 'test-user',
    storefront: 'us',
  })
  // What Apple says of the playlist itself, when its tracks are "not found".
  const answer = (playlist: () => Response) => {
    globalThis.fetch = async (input) =>
      String(input).includes('/tracks') ? new Response('{}', { status: 404 }) : playlist()
  }
  const one = (attributes: object, tracks?: { data?: object; next?: string }) => () =>
    Response.json({
      data: [
        {
          id: 'p.one',
          attributes: { name: 'New', ...attributes },
          ...(tracks && { relationships: { tracks } }),
        },
      ],
    })
  // Only what Apple says itself counts.
  for (const empty of [one({ trackCount: 0 }), one({}, { data: [] })]) {
    answer(empty)
    assert.deepEqual(await provider.tracks('p.one'), [])
  }
  for (const other of [
    one({}),
    one({}, {}),
    one({}, { data: {} }),
    one({ trackCount: 12 }),
    one({ trackCount: 12 }, { data: [] }),
    one({ trackCount: 0 }, { data: [{ id: 'i.1' }] }),
    one({}, { data: [], next: '/v1/me/library/playlists/p.one/tracks?offset=100' }),
  ]) {
    answer(other)
    await assert.rejects(provider.tracks('p.one'), /could not find that playlist/)
  }
  answer(() => Response.json({ data: [{ id: 'p.two', attributes: { trackCount: 0 } }] }))
  await assert.rejects(provider.tracks('p.one'), /could not find that playlist/)
  answer(() => Response.json({ data: [] }))
  await assert.rejects(provider.tracks('p.one'), /could not find that playlist/)
  answer(() => new Response('{}', { status: 404 }))
  await assert.rejects(provider.tracks('p.one'), /could not find that playlist/)
  answer(() => new Response('{}', { status: 401 }))
  await assert.rejects(provider.tracks('p.one'), /refused access/)
  // Any other failure of the tracks is one, whatever the playlist says.
  globalThis.fetch = async (input) =>
    String(input).includes('/tracks')
      ? new Response('{}', { status: 403 })
      : one({ trackCount: 0 })()
  await assert.rejects(provider.tracks('p.one'), /refused access/)
})
test('an Apple playlist that is lost after its first page is not an empty one', async () => {
  const provider = new AppleProvider({
    developerToken: 'test-developer',
    userToken: 'test-user',
    storefront: 'us',
  })
  let asked = 0
  globalThis.fetch = async (input) => {
    asked++
    if (!String(input).includes('/tracks'))
      return Response.json({ data: [{ id: 'p.one', attributes: { trackCount: 0 } }] })
    return String(input).includes('offset')
      ? new Response('{}', { status: 404 })
      : Response.json({
          data: [{ id: 'i.1', attributes: { name: 'Song', artistName: 'Artist' } }],
          next: '/v1/me/library/playlists/p.one/tracks?offset=100',
        })
  }
  await assert.rejects(provider.tracks('p.one'), /could not find that playlist/)
  assert.equal(asked, 2)
})
test('YouTube follows pagination and uses playlist entry IDs for deletion', async () => {
  const calls: { url: string; method?: string }[] = []
  globalThis.fetch = async (input, init) => {
    calls.push({ url: String(input), method: init?.method })
    if (init?.method === 'DELETE') return new Response(null, { status: 204 })
    if (String(input).includes('/videos?'))
      return Response.json({
        items: [
          { id: 'video-one', contentDetails: { duration: 'PT3M5S' } },
          {
            id: 'video-two',
            snippet: {
              description:
                'Provided to YouTube by Label\n\nTwo · Artist · Guest\n\nFirst Album\n\n℗ 1984 Label\n\nReleased on: 1984-06-01\n',
            },
          },
        ],
      })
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
  assert.equal(tracks[0].duration, 185)
  // Label-supplied descriptions are the only source of album and date.
  assert.deepEqual(
    [tracks[1].title, tracks[1].artist, tracks[1].album, tracks[1].releaseDate],
    ['Two', 'Artist, Guest', 'First Album', '1984-06-01'],
  )
  await provider.remove('playlist', tracks[0])
  assert.match(calls[3].url, /id=entry-one/)
  assert.equal(calls[3].method, 'DELETE')
})
test('incomplete snapshots fail; unavailable entries are kept and flagged', async () => {
  const provider = new YoutubeProvider('test-access')
  globalThis.fetch = async () => Response.json({})
  await assert.rejects(provider.tracks('playlist'), /incomplete playlist/)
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
  const tracks = await provider.tracks('playlist')
  assert.equal(tracks.length, 1)
  assert.equal(tracks[0].unavailable, true)
  assert.equal(tracks[0].entryId, 'private')
})
test('provider errors never expose the response body or tokens', async () => {
  globalThis.fetch = async () => new Response('private-token-and-account-data', { status: 403 })
  const provider = new YoutubeProvider('test-access')
  await assert.rejects(provider.listPlaylists(), (error) => {
    assert.match((error as Error).message, /reconnect/)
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
  await assert.rejects(new YoutubeProvider('test-access').listPlaylists(), (error) => {
    assert.match((error as Error).message, /daily request limit/)
    assert.doesNotMatch((error as Error).message, /private-provider-detail/)
    return true
  })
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
  await assert.rejects(finishOAuth('code', 'wrong-state', flow.cookie), /session expired/)
  assert.equal(called, false)
  delete process.env.GOOGLE_CLIENT_ID
  delete process.env.GOOGLE_CLIENT_SECRET
  delete process.env.WEBUI_BASE_URL
})

test('an Apple playlist with an entry that has no id is refused, not read without it', async () => {
  globalThis.fetch = async () =>
    Response.json({ data: [{ id: 'i.1', attributes: { name: 'One' } }, { attributes: {} }] })
  const provider = new AppleProvider({
    developerToken: 'developer',
    userToken: 'user',
    storefront: 'us',
  })
  await assert.rejects(provider.tracks('p.1'), /incomplete playlist/)
})

test('a track is added to a YouTube playlist at the place asked for', async () => {
  const sent: unknown[] = []
  globalThis.fetch = async (_input, init) => {
    sent.push(JSON.parse(String(init?.body)).snippet.position)
    return Response.json({ id: 'entry' })
  }
  const provider = new YoutubeProvider('access')
  const track = { id: 'video', title: 'One', artist: 'Artist' }
  await provider.add('playlist', track, 0)
  await provider.add('playlist', track)
  assert.deepEqual(sent, [0, undefined])
})
