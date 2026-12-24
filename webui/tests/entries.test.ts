import assert from 'node:assert/strict'
import { test } from 'node:test'

import { artworkUrl, firstArtwork } from '../lib/bridge/artwork.ts'
import type { Comparison, Match, Pair, Plan, Track } from '../lib/bridge/types.ts'
import {
  additionRows,
  applyLabel,
  attentionCount,
  buildEntries,
  entryStatus,
  findEntry,
  idleLabel,
  mentionsReconnect,
  optionsSummary,
  readyToApply,
  removalsByHand,
  toDecide,
  toReview,
  waitingLabel,
  searchOutcome,
  waitingNote,
} from '../lib/entries.ts'
import { changedText } from '../lib/format.ts'
import { countStates, songRows } from '../lib/lines.ts'
import { downloadsMatter } from '../lib/readiness.ts'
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
    createdAt: new Date().toISOString(),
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
    label: '2 ready to apply',
    attention: true,
  })
  const [downloading] = buildEntries(
    [playlist(URL_ONE, { status: 'running', progress: { current: 1, total: 4 } })],
    [],
    [],
  )
  assert.equal(entryStatus(downloading).label, 'Downloading 1 of 4')
  // The downloader being offline is not something to fix on this playlist.
  assert.deepEqual(entryStatus(downloading, true), {
    tone: '',
    label: 'Download interrupted',
    attention: false,
  })
  const [paused] = buildEntries([], [pair({ enabled: false })], [])
  assert.equal(entryStatus(paused).label, 'Hourly checks paused')
  const [fine] = buildEntries([], [pair()], [])
  assert.deepEqual(entryStatus(fine), { tone: 'status-ok', label: 'In sync', attention: false })
})

test('a playlist is counted exactly when its status is a warning or a failure', () => {
  const entries = buildEntries(
    [
      playlist(URL_ONE, { status: 'partial' }),
      playlist('https://music.apple.com/us/playlist/b/pl.failed', { status: 'failed' }),
    ],
    [
      pair({ id: 'failed', error: 'Session expired.' }),
      pair({ id: 'waiting' }),
      pair({ id: 'fine' }),
    ],
    [plan({ pairId: 'waiting', removals: [track('y2')] })],
  )
  for (const entry of entries) {
    const status = entryStatus(entry)
    assert.equal(status.attention, ['status-warn', 'status-bad'].includes(status.tone), entry.key)
  }
  const partly = (lastError: string) =>
    entryStatus(buildEntries([playlist(URL_ONE, { status: 'partial', lastError })], [], [])[0])
  assert.deepEqual(partly('3 of 5 tracks failed. The activity log says why.'), {
    tone: 'status-warn',
    label: 'Some tracks failed',
    attention: true,
  })
  // On a sync's page the status leads to the section about the download.
  const synced = entryStatus(
    buildEntries(
      [playlist(URL_ONE, { status: 'partial', lastError: 'x' })],
      [pair({ id: 'a', downloadUrl: URL_ONE })],
      [],
    )[0],
  )
  assert.deepEqual([synced.label, synced.about], ['Some downloads failed', 'download'])
  // With changes waiting too, both are said and each leads to its own section.
  const both = (status: 'failed' | 'partial') =>
    entryStatus(
      buildEntries(
        [playlist(URL_ONE, { status, lastError: 'x' })],
        [pair({ id: 'a', downloadUrl: URL_ONE })],
        [plan({ additions: [match(track('1'), track('2'))] })],
      )[0],
    )
  assert.deepEqual(both('failed'), {
    tone: 'status-bad',
    label: 'Last download failed',
    attention: true,
    about: 'download',
    also: { label: '1 ready to apply' },
  })
  assert.deepEqual(both('partial'), {
    tone: 'status-warn',
    label: '1 ready to apply',
    attention: true,
    also: { label: 'some downloads failed', about: 'download' },
  })
  const running = (current: number, total: number) =>
    entryStatus(
      buildEntries(
        [playlist(URL_ONE, { status: 'running', progress: { current, total } })],
        [],
        [],
      )[0],
    ).label
  assert.equal(running(3, 0), 'Downloading track 3')
  assert.equal(running(0, 0), 'Downloading')
  assert.equal(entryStatus(entries[3]).label, 'Some tracks missing')
  assert.equal(entryStatus(entries[3]).tone, '')
  // A failed check, waiting changes and a failed download.
  assert.equal(attentionCount(entries), 3)
})

test('what is waiting is said in one vocabulary', () => {
  const undecided = match(track('1'))
  const ready = match(track('2'), track('y2'))
  const issue = {
    id: 'i',
    side: 'destination' as const,
    kind: 'changed' as const,
    position: 0,
    candidates: [],
  }
  const mixed = plan({
    additions: [undecided, ready, match(track('3'), track('y3'))],
    removals: [track('y9')],
    issues: [issue],
  })
  // Apply is unavailable while a track to add is undecided: what is ready waits.
  assert.equal(waitingLabel(mixed), '2 to decide · 3 waiting to apply')
  // A problem track does not hold Apply back.
  assert.equal(
    waitingLabel(plan({ additions: [ready], issues: [issue] })),
    '1 to decide · 1 ready to apply',
  )
  assert.deepEqual(readyToApply(mixed), { additions: 2, removals: 1 })
  assert.equal(applyLabel(mixed), 'Apply 2 additions and 1 removal')
  // A part that is zero is left out.
  assert.equal(waitingLabel(plan({ issues: [issue] })), '1 to decide')
  assert.equal(waitingLabel(plan({ additions: [ready] })), '1 ready to apply')
  assert.equal(applyLabel(plan({ additions: [ready] })), 'Apply 1 addition')
  assert.equal(applyLabel(plan({ removals: [track('a'), track('b')] })), 'Apply 2 removals')
  assert.equal(applyLabel(plan({ additions: [undecided] })), 'Apply')
  assert.equal(waitingLabel(plan()), '')
  assert.equal(waitingLabel(undefined), '')
  assert.equal(waitingLabel(plan({ state: 'failed', additions: [ready] } as Partial<Plan>)), '')
})

test('removals the following service cannot make are not counted as applied', () => {
  const byHand = plan({
    additions: [match(track('1'), track('y1'))],
    removals: [track('a'), track('b')],
    blocked: 'Apple Music does not let apps remove playlist tracks.',
  })
  assert.equal(removalsByHand(byHand), true)
  assert.deepEqual(readyToApply(byHand), { additions: 1, removals: 0 })
  assert.equal(applyLabel(byHand), 'Apply 1 addition')
  assert.equal(waitingLabel(byHand), '1 ready to apply · 2 to remove yourself')
  assert.equal(removalsByHand(plan({ removals: [track('a')] })), false)
  assert.equal(entryStatus(buildEntries([], [pair()], [byHand])[0]).attention, true)
})

test('an error about a lost connection gets the link to the sync services', () => {
  assert.equal(
    mentionsReconnect('The YouTube Music session expired. Disconnect and reconnect YouTube Music.'),
    true,
  )
  assert.equal(mentionsReconnect('Apple Music is not connected.'), true)
  assert.equal(mentionsReconnect('Reconnect Apple Music to check this playlist.'), true)
  assert.equal(mentionsReconnect('YouTube Music did not answer. Try again.'), false)
  // Naming the fix only to rule it out is not a reason to offer it.
  assert.equal(
    mentionsReconnect(
      'Today’s search allowance on YouTube Music is used up. Reconnecting does not reset the limit.',
    ),
    false,
  )
  assert.equal(mentionsReconnect(undefined), false)
})

test('the options of a sync are summed up in words', () => {
  assert.equal(
    optionsSummary({ mode: 'mirror', auto: 'off', rules: true, download: false }),
    'Additions and removals · you review everything · library rules on',
  )
  assert.equal(
    optionsSummary({ mode: 'add', auto: 'additions', rules: false, download: true }),
    'Additions only · verified tracks added automatically · library rules off · Apple Music playlist downloaded',
  )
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

test('changes too old to apply are waiting, not ready', () => {
  const made = Date.parse('2026-03-01T12:00:00Z')
  const old = plan({
    createdAt: new Date(made).toISOString(),
    additions: [match(track('1'), track('y1'))],
    removals: [track('y2')],
  })
  const minutes = (count: number) => made + count * 60_000
  // Apply is accepted for thirty minutes after the check, as the engine counts them.
  assert.equal(waitingLabel(old, minutes(30)), '2 ready to apply')
  assert.equal(waitingLabel(old, minutes(30) + 1), '2 waiting to apply')
  const [entry] = buildEntries([], [pair()], [old])
  assert.equal(entryStatus(entry, false, minutes(5)).label, '2 ready to apply')
  assert.deepEqual(entryStatus(entry, false, minutes(31)), {
    tone: 'status-warn',
    label: '2 waiting to apply',
    attention: true,
  })
  // What is to decide and what the person removes read as before.
  const mixed = plan({
    createdAt: new Date(made).toISOString(),
    additions: [match(track('1'), track('y1')), match(track('2'))],
  })
  assert.equal(waitingLabel(mixed, minutes(31)), '1 to decide · 1 waiting to apply')
  // The button still names what it would write once the playlists are checked again.
  assert.equal(applyLabel(old), 'Apply 1 addition and 1 removal')
})

test('the other additions keep their names when one leaves the list', () => {
  const additions = ['a', 'b', 'a', 'c'].map((id) => ({ source: { id } }) as Match)
  const before = additionRows(additions)
  assert.equal(new Set(before).size, 4)
  assert.deepEqual(additionRows(additions.slice(1)).slice(0, 1), [before[1]])
  assert.equal(additionRows(additions.slice(1))[2], before[3])
  // An id that holds the separator is not taken for another row.
  assert.deepEqual(additionRows([{ source: { id: 'a#1' } }, ...additions] as Match[]).slice(0, 2), [
    'a#1#0',
    'a#0',
  ])
})

test('a sign-in for downloads matters only to someone who downloads', () => {
  assert.equal(downloadsMatter(1, 0), true)
  assert.equal(downloadsMatter(1, 2), true)
  assert.equal(downloadsMatter(0, 1), false)
  // Nothing set up yet: it is the first step.
  assert.equal(downloadsMatter(0, 0), true)
})

test('a download that was cut short is not said to be the first', () => {
  const label = (extra: Partial<PlaylistView>) =>
    entryStatus({ key: 'k', name: 'Mix', href: '', playlist: playlist('u', extra) } as never).label
  assert.equal(label({ status: 'idle' }), 'Waiting for first download')
  assert.equal(
    label({ status: 'idle', lastDownloaded: '2026-01-01T00:00:00Z' }),
    'Waiting for the next check',
  )
  assert.equal(idleLabel({ lastDownloaded: null }), 'Waiting for first download')
})

test('a running check is always shown, and the playlist stays among those that wait', () => {
  const label = (found: Partial<Pair>, plans: Plan[] = []) =>
    entryStatus(buildEntries([], [pair(found)], plans, 'a')[0])
  const checking = { tone: 'status-busy', label: 'Checking…', attention: false }
  assert.deepEqual(label({ id: 'a', checkedAt: undefined }), checking)
  assert.deepEqual(label({ id: 'a', stale: 'rules' }), checking)
  assert.deepEqual(label({ id: 'a' }), checking)
  // A failed check that is tried again.
  assert.deepEqual(label({ id: 'a', error: 'Session expired.' }), { ...checking, attention: true })
  const changes = {
    id: 'p',
    pairId: 'a',
    state: 'pending',
    createdAt: new Date().toISOString(),
    additions: [{ id: '1', track: { title: 'Song' }, state: 'ready' }],
    removals: [],
    unmatchedDestination: [],
  } as unknown as Plan
  const waiting = label({ id: 'a' }, [changes])
  assert.match(waiting.label, /^.+ · checking…$/)
  assert.deepEqual([waiting.tone, waiting.attention], ['status-warn', true])
  assert.equal(label({ id: 'b' }).label, 'In sync')
})

test('what a missing sign-in means is not said before the syncs are known', async () => {
  const { downloadsNeeded } = await import('../lib/readiness.ts')
  const read = (pairs?: number, error = '') => ({
    snapshot: pairs === undefined ? null : { pairs: Array.from({ length: pairs }) },
    error,
  })
  assert.equal(downloadsNeeded(1, read()), true)
  assert.equal(downloadsNeeded(0, read()), undefined)
  assert.equal(downloadsNeeded(0, read(undefined, 'No answer.')), false)
  assert.equal(downloadsNeeded(0, read(0)), true)
  assert.equal(downloadsNeeded(0, read(2)), false)
})

test('changes being applied are said before a download that failed', () => {
  const applying = (status: 'complete' | 'failed') =>
    entryStatus(
      buildEntries(
        [playlist(URL_ONE, { status, lastError: 'x' })],
        [pair({ id: 'a', downloadUrl: URL_ONE })],
        [plan({ state: 'applying', additions: [match(track('1'), track('2'))] })],
      )[0],
    )
  assert.deepEqual(applying('complete'), {
    tone: 'status-busy',
    label: 'Applying changes…',
    attention: false,
  })
  assert.deepEqual(applying('failed'), {
    tone: 'status-busy',
    label: 'Applying changes…',
    attention: true,
    also: { label: 'last download failed', about: 'download' },
  })
})

test('what an apply leaves to decide keeps the playlist in its place', () => {
  const status = (fields: Partial<Plan>, last: Partial<PlaylistView> = {}) =>
    entryStatus(
      buildEntries(
        [playlist(URL_ONE, last)],
        [pair({ id: 'a', downloadUrl: URL_ONE })],
        [plan({ state: 'applying', additions: [match(track('1'), track('2'))], ...fields })],
      )[0],
    )
  assert.equal(status({}).attention, false)
  assert.equal(status({ additions: [match(track('1'))] }).attention, true)
  assert.deepEqual(status({}, { status: 'partial', lastError: 'x' }).also, {
    label: 'some downloads failed',
    about: 'download',
  })
  assert.equal(status({}, { status: 'partial' }).also, undefined)
  // The web UI stopped answering: nobody can say whether they are applied.
  assert.deepEqual(status({ lost: true }), {
    tone: '',
    label: 'Apply not confirmed',
    attention: false,
  })
})

test('what an apply did is said without what it did not', () => {
  assert.equal(changedText(2, 1), 'Added 2 tracks, removed 1 track')
  assert.equal(changedText(1, 0), 'Added 1 track')
  assert.equal(changedText(0, 2, true), 'Automatically removed 2 tracks')
  assert.equal(changedText(0, 0), 'Nothing was added or removed')
})

test('a track without a recording says why it waits', () => {
  const source = { id: 's', title: 'Song', artist: 'A' }
  const note = (count: number, reason?: string) =>
    waitingNote({ source, candidates: Array(count).fill(source), reason })
  assert.match(note(0, 'No recording found'), /^No matching recording was found\. Select Search/)
  assert.match(note(0), /^No matching recording was found/)
  assert.match(
    note(0, 'Not searched yet: today’s search allowance is used up'),
    /^Not searched for/,
  )
  assert.match(note(2, 'Several recordings fit'), /^Several recordings fit/)
  // Search results that are not the track are not said to fit.
  assert.match(
    note(2, 'No clear match'),
    /^No clear match .* a recording if one is right, or select/,
  )
  assert.match(
    note(1, 'No clear match'),
    /^No clear match .* the recording if it is right, or select/,
  )
})

test('a search says what it brought', () => {
  const list = (...ids: string[]) => ({
    candidates: ids.map((id) => ({ id, title: id, artist: 'A' })),
  })
  const said = (before: string[], after: string[], query?: string) => {
    const { text, changed } = searchOutcome(list(...before), list(...after), query)
    assert.equal(changed, !text.startsWith('Nothing'))
    return text
  }
  assert.equal(said([], []), 'Nothing was found for this track.')
  assert.equal(said([], [], 'zzz'), 'Nothing was found for “zzz”.')
  assert.equal(said(['a'], ['a'], 'zzz'), 'Nothing new was found for “zzz”.')
  assert.equal(said([], ['a'], 'zzz'), '1 recording was found for “zzz”.')
  assert.equal(said([], ['a', 'b']), '2 recordings were found for this track.')
  // One that made room for a new one does not count.
  assert.equal(said(['a', 'b'], ['c', 'a']), '1 recording was added to the list.')
  assert.equal(said(['a'], ['b', 'c', 'a']), '2 recordings were added to the list.')
  assert.equal(said(['a'], ['b', 'a'], 'zzz'), '1 recording for “zzz” was added to the list.')
  // The search can settle which one is meant.
  const target = { id: 'a', title: 'Song', artist: 'A', album: 'First' }
  const settled = searchOutcome(list('a', 'b'), { ...list('a', 'b'), target }, 'zzz')
  assert.deepEqual(settled, { text: '“Song · First” is now chosen.', changed: true })
  assert.equal(
    searchOutcome(list(), { ...list('a'), target: { ...target, album: undefined } }).text,
    '1 recording was found for this track. “Song” is now chosen.',
  )
  // For a problem track, a recording that follows the rules is suggested.
  const suggested = (id?: string) => ({ ...list('a'), suggestedId: id })
  assert.equal(
    searchOutcome(list(), suggested('a')).text,
    '1 recording was found for this track. “a” is now suggested.',
  )
  assert.equal(
    searchOutcome(suggested('a'), suggested('a')).text,
    'Nothing new was found for this track.',
  )
  assert.equal(
    searchOutcome(suggested('a'), suggested()).text,
    'Nothing new was found for this track.',
  )
  // One that was chosen before is not news.
  assert.equal(
    searchOutcome({ ...list('a'), target }, { ...list('a'), target }).text,
    'Nothing new was found for this track.',
  )
})
