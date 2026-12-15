import assert from 'node:assert/strict'
import { test } from 'node:test'

import { artworkUrl, firstArtwork } from '../lib/bridge/artwork.ts'
import type { Comparison, Match, Pair, Plan, Track } from '../lib/bridge/types.ts'
import { buildEntries, entryStatus, findEntry, toDecide, toReview } from '../lib/entries.ts'
import { countStates, songRows } from '../lib/lines.ts'
import { parseM3uTracks, type PlaylistView } from '../lib/store.ts'

const playlist = (url: string, extra: Partial<PlaylistView> = {}): PlaylistView => ({
  url,
  name: 'Mix',
  status: 'complete',
  songCount: 3,
  availableCount: 3,
  missingCount: 0,
  lastDownloaded: null,
  startedAt: null,
  failedAt: null,
  lastError: '',
  progress: null,
  playlistFile: null,
  artwork: null,
  ...extra,
})
const pair = (extra: Partial<Pair> = {}): Pair => ({
  id: 'a',
  name: 'Mix',
  source: 'apple',
  sourceId: 'p.1',
  destinationId: 'yt1',
  sourceName: 'Mix',
  destinationName: 'Mix',
  mode: 'mirror',
  interval: 3600,
  enabled: true,
  checkedAt: '2026-01-01T00:00:00Z',
  ...extra,
})
const track = (id: string, extra: Partial<Track> = {}): Track => ({
  id,
  title: `Song ${id}`,
  artist: 'Artist',
  ...extra,
})
const plan = (extra: Partial<Plan> = {}): Plan =>
  ({
    id: 'plan',
    pairId: 'a',
    createdAt: '2026-01-01T00:00:00Z',
    additions: [],
    removals: [],
    unmatchedDestination: [],
    unchanged: 0,
    state: 'pending',
    ...extra,
  }) as Plan
const match = (source: Track, target?: Track): Match =>
  ({ source, target, candidates: [], confidence: 1 }) as unknown as Match

const URL_ONE = 'https://music.apple.com/us/playlist/mix/pl.abc123'

test('a pair and the download of its Apple Music playlist are one entry', () => {
  const entries = buildEntries(
    [playlist(URL_ONE), playlist('https://music.apple.com/us/playlist/other/pl.zzz')],
    // The same playlist under another storefront and slug.
    [pair({ downloadUrl: 'https://music.apple.com/gb/playlist/renamed/pl.abc123' })],
    [],
  )
  assert.equal(entries.length, 2)
  assert.equal(entries[0].key, 'pair:a')
  assert.equal(entries[0].playlist?.url, URL_ONE)
  assert.equal(entries[1].pair, undefined)
})

test('a pair without a download and an unrelated download stay separate', () => {
  const entries = buildEntries([playlist(URL_ONE)], [pair()], [])
  assert.deepEqual(
    entries.map((entry) => entry.key),
    ['pair:a', 'url:pl.abc123'],
  )
})

test('an entry is found by pair id, or by any address of its download', () => {
  const entries = buildEntries([playlist(URL_ONE)], [pair({ id: 'b' })], [])
  assert.equal(findEntry(entries, { pair: 'b' })?.key, 'pair:b')
  assert.equal(findEntry(entries, { url: `${URL_ONE}?l=en` })?.key, 'url:pl.abc123')
  assert.equal(findEntry(entries, { pair: 'gone' }), undefined)
  assert.equal(findEntry(entries, {}), undefined)
})

test('the pair cover is preferred, then the download cover', () => {
  const cover = 'https://is1-ssl.mzstatic.com/a/160x160bb.jpg'
  const [joined] = buildEntries(
    [playlist(URL_ONE, { artwork: cover })],
    [pair({ downloadUrl: URL_ONE })],
    [],
  )
  assert.equal(joined.artwork, cover)
})

test('status shows the most pressing thing first', () => {
  const [failedCheck] = buildEntries([], [pair({ error: 'Session expired.' })], [])
  assert.equal(entryStatus(failedCheck).label, 'Last check failed')
  const changes = plan({ additions: [match(track('1'), track('y1'))], removals: [track('y2')] })
  const [waiting] = buildEntries(
    [playlist(URL_ONE, { status: 'running', progress: { current: 1, total: 4 } })],
    [pair({ downloadUrl: URL_ONE })],
    [changes],
  )
  assert.deepEqual(entryStatus(waiting), {
    tone: 'status-warn',
    label: '2 changes to review',
    attention: true,
  })
  const [downloading] = buildEntries(
    [playlist(URL_ONE, { status: 'running', progress: { current: 1, total: 4 } })],
    [],
    [],
  )
  assert.equal(entryStatus(downloading).label, 'Downloading 1 of 4')
  assert.equal(entryStatus(downloading, true).label, 'Download interrupted')
  const [paused] = buildEntries([], [pair({ enabled: false })], [])
  assert.equal(entryStatus(paused).label, 'Hourly checks paused')
  const [fine] = buildEntries([], [pair()], [])
  assert.deepEqual(entryStatus(fine), { tone: 'status-ok', label: 'In sync', attention: false })
})

test('counts ignore changes that are no longer pending', () => {
  const stale = plan({ state: 'failed', additions: [match(track('1'))] } as Partial<Plan>)
  assert.equal(toReview(stale), 0)
  const pending = plan({ additions: [match(track('1')), match(track('2'), track('y2'))] })
  assert.equal(toReview(pending), 2)
  assert.equal(toDecide(pending), 1)
})

test('each row of the comparison gets what a sync would do with it', () => {
  const comparison: Comparison = {
    checkedAt: '2026-01-01T00:00:00Z',
    rows: [
      {
        state: 'same',
        source: track('1'),
        destination: track('y1'),
        sourcePosition: 1,
        destinationPosition: 1,
      },
      {
        state: 'moved',
        source: track('2'),
        destination: track('y2'),
        sourcePosition: 2,
        destinationPosition: 3,
      },
      { state: 'missing', source: track('3'), sourcePosition: 3 },
      { state: 'missing', source: track('4'), sourcePosition: 4 },
      { state: 'missing', source: track('5'), sourcePosition: 5 },
      {
        state: 'same',
        source: track('6'),
        destination: track('y6'),
        sourcePosition: 6,
        destinationPosition: 4,
      },
      { state: 'extra', destination: track('y7'), destinationPosition: 5 },
      { state: 'extra', destination: track('y8'), destinationPosition: 6 },
    ],
    sourceCount: 6,
    destinationCount: 6,
    moved: 1,
    missing: 3,
    extra: 2,
  }
  const pending = plan({
    additions: [match(track('3'), track('y3')), match(track('4'))],
    removals: [track('y7')],
    issues: [
      {
        id: 'i',
        side: 'destination',
        kind: 'not-original',
        position: 3,
        now: track('y6'),
        candidates: [],
      },
    ],
  })
  // YouTube Music leads here, so the leading track is the YouTube one.
  const rows = songRows(comparison, pending, pair({ source: 'youtube' }))
  assert.deepEqual(
    rows.map((row) => row.state),
    ['same', 'moved', 'add', 'conflict', 'only', 'conflict', 'remove', 'only'],
  )
  assert.equal(rows[1].youtube?.id, '2')
  assert.equal(rows[1].apple?.id, 'y2')
  assert.equal(rows[1].youtubePosition, 2)
  assert.equal(rows[1].applePosition, 3)
  assert.equal(rows[2].apple, undefined)
  assert.equal(rows[6].youtube, undefined)
  assert.deepEqual(countStates(rows), {
    same: 1,
    moved: 1,
    add: 1,
    remove: 1,
    conflict: 2,
    only: 2,
  })
  // Without pending changes nothing is planned for a track on one side only.
  assert.deepEqual(
    songRows(comparison, undefined, pair()).map((row) => row.state),
    ['same', 'moved', 'only', 'only', 'only', 'same', 'only', 'only'],
  )
})

test('cover addresses are kept only for the services’ image hosts', () => {
  assert.equal(
    artworkUrl('https://is1-ssl.mzstatic.com/image/thumb/x/{w}x{h}bb.{f}'),
    'https://is1-ssl.mzstatic.com/image/thumb/x/160x160bb.jpg',
  )
  assert.equal(
    artworkUrl('https://i.ytimg.com/vi/abc/mqdefault.jpg'),
    'https://i.ytimg.com/vi/abc/mqdefault.jpg',
  )
  assert.equal(artworkUrl('http://is1-ssl.mzstatic.com/a.jpg'), undefined)
  assert.equal(artworkUrl('https://evil.example/mzstatic.com/a.jpg'), undefined)
  assert.equal(artworkUrl('https://notmzstatic.com/a.jpg'), undefined)
  assert.equal(artworkUrl('javascript:alert(1)'), undefined)
  assert.equal(artworkUrl(undefined), undefined)
  assert.equal(firstArtwork([{}, { artwork: 'a' }, { artwork: 'b' }]), 'a')
})

test('a playlist file lists its tracks in order', () => {
  const tracks = parseM3uTracks(
    '﻿#EXTM3U\n#PLAYLIST:Mix\n#EXTINF:214,Artist - Song - Live\nA/01 Song.m4a\n#EXTINF:-1,Only Title\nb.m4a\n\nMusic/Band/03 - Plain File.m4a\n',
  )
  assert.deepEqual(tracks, [
    { title: 'Song - Live', artist: 'Artist', duration: 214 },
    { title: 'Only Title', artist: '' },
    { title: 'Plain File', artist: '' },
  ])
})
