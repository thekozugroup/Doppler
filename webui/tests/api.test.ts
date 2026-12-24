import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  actionError,
  ApiError,
  isReachable,
  notKnown,
  onReachable,
  outcomeUnknown,
  reasonNow,
  request,
  ShownError,
  whileRetrying,
} from '../lib/api.ts'

test('actionError says what did not happen, then why', () => {
  const what = 'The playlist was not removed.'
  // No answer at all.
  assert.equal(
    actionError(new ApiError('The web UI cannot be reached.', 0), what),
    'It is not known whether the playlist was removed. The web UI cannot be reached.',
  )
  // An error answer without a reason of its own.
  assert.equal(
    actionError(
      new ApiError('The server answered with an error (502). Try again.', 502, undefined, true),
      what,
    ),
    'It is not known whether the playlist was removed. Try again.',
  )
  // The server's own reason is shown as it is.
  assert.equal(
    actionError(new ApiError('The playlist list could not be written.', 500), what),
    'The playlist list could not be written.',
  )
  assert.equal(actionError(new ShownError('Written for the user.'), what), 'Written for the user.')
  // Not the web UI's answer: trying again would not help, so the advice is kept.
  assert.equal(
    actionError(
      new ApiError('Something other than the web UI answered.', 200, undefined, false, true),
      what,
    ),
    'It is not known whether the playlist was removed. Something other than the web UI answered.',
  )
  // Anything else that was thrown.
  assert.equal(
    actionError(new TypeError('x is undefined'), what),
    'The playlist was not removed. Try again.',
  )
})

test('whileRetrying replaces the request to try again', () => {
  assert.equal(
    whileRetrying('The web UI cannot be reached. Check that it is running, then try again.'),
    'The web UI cannot be reached. Check that it is running. This page tries again by itself.',
  )
  assert.equal(
    whileRetrying('The log could not be read. Try again.'),
    'The log could not be read. This page tries again by itself.',
  )
})

test('only an answer with a reason of its own says for certain that nothing was done', () => {
  assert.equal(outcomeUnknown(new ApiError('A playlist has changed.', 409)), false)
  assert.equal(outcomeUnknown(new ShownError('Written for the user.')), false)
  // The connection was lost, a proxy stopped waiting, or a page of another server came back.
  assert.equal(outcomeUnknown(new ApiError('The web UI cannot be reached.', 0)), true)
  assert.equal(outcomeUnknown(new ApiError('An error (504).', 504, undefined, true)), true)
  assert.equal(outcomeUnknown(new ApiError('Something else.', 200, undefined, false, true)), true)
  // Thrown in the page itself: nothing says that the server did anything.
  assert.equal(outcomeUnknown(new TypeError('x is undefined')), false)
})

test('notKnown turns what did not happen into what cannot be told', () => {
  for (const [what, said] of [
    ['Your choice was not saved.', 'It is not known whether your choice was saved.'],
    ['Hourly checks were not paused.', 'It is not known whether hourly checks were paused.'],
    ['Apple Music was not connected.', 'It is not known whether Apple Music was connected.'],
    ['The sync was not set up.', 'It is not known whether the sync was set up.'],
    ['Not saved.', 'It is not known whether this was saved.'],
    // True either way.
    ['The check did not finish.', 'The check did not finish.'],
  ])
    assert.equal(notKnown(what), said)
})

test('every request of the page carries the header that tells it from another site’s', async (t) => {
  const sent: Array<Record<string, string>> = []
  t.mock.method(globalThis, 'fetch', async (_path: string, init: RequestInit) => {
    sent.push(init.headers as Record<string, string>)
    return Response.json({})
  })
  await request('/api/bridge?playlists=youtube')
  await request('/api/bridge', { headers: { 'Content-Type': 'application/json' } })
  assert.deepEqual(sent, [
    { 'X-Requested-With': 'gamdl' },
    { 'X-Requested-With': 'gamdl', 'Content-Type': 'application/json' },
  ])
})

test('an answer that breaks off is no answer', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => ({
    ok: true,
    status: 200,
    text: async () => {
      throw new TypeError('terminated')
    },
  }))
  await assert.rejects(request('/api/bridge'), (error: unknown) => {
    assert.equal(outcomeUnknown(error), true)
    return true
  })
})

test('a reason stops saying that the web UI cannot be reached once it answers', () => {
  const lost = 'The web UI cannot be reached. Check that it is running, then try again.'
  const said = actionError(new ApiError(lost, 0), 'Not saved.')
  assert.equal(reasonNow(said, false), said)
  assert.equal(
    reasonNow(said, true),
    'It is not known whether this was saved. No answer came. Try again.',
  )
  assert.equal(
    reasonNow(
      said.replace(', then try again.', ', then press Enter in the field to try again.'),
      true,
    ),
    'It is not known whether this was saved. No answer came. Press Enter in the field to try again.',
  )
  assert.equal(reasonNow('The playlist is private.', true), 'The playlist is private.')
})

test('a request tells whether the web UI answers', async () => {
  const real = globalThis.fetch
  const seen: boolean[] = []
  globalThis.fetch = () => Promise.resolve(new Response('{}'))
  await request('/api/status')
  const stop = onReachable(() => seen.push(isReachable()))
  try {
    globalThis.fetch = () => Promise.reject(new TypeError('refused'))
    await assert.rejects(request('/api/status'))
    await assert.rejects(request('/api/status'))
    globalThis.fetch = () => Promise.resolve(new Response('{"error":"x"}', { status: 500 }))
    await assert.rejects(request('/api/status'))
  } finally {
    globalThis.fetch = real
    stop()
  }
  assert.deepEqual(seen, [false, true])
})
