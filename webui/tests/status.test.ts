import assert from 'node:assert/strict'
import { test } from 'node:test'

import { withoutPlaylists } from '../lib/status.ts'

const snapshot = {
  playlists: [{ url: 'a' }, { url: 'b' }, { url: 'c' }],
  summary: { total: 3 },
} as unknown as Parameters<typeof withoutPlaylists>[0]

test('withoutPlaylists hides every playlist being removed', () => {
  assert.equal(withoutPlaylists(snapshot, new Set()), snapshot)
  assert.equal(withoutPlaylists(snapshot, new Set(['z'])), snapshot)
  const one = withoutPlaylists(snapshot, new Set(['b']))
  assert.deepEqual(
    one.playlists.map((p) => p.url),
    ['a', 'c'],
  )
  assert.equal(one.summary.total, 2)
  // Two removals on their way: the answer to one does not bring the other back.
  const two = withoutPlaylists(snapshot, new Set(['a', 'b']))
  assert.deepEqual(
    two.playlists.map((p) => p.url),
    ['c'],
  )
  assert.equal(two.summary.total, 1)
})

test('inOrder refuses an answer older than the one shown', async () => {
  const { inOrder } = await import('../lib/status.ts')
  const reads = inOrder()
  const poll = reads.ask()
  const afterAction = reads.ask()
  assert.equal(reads.current(afterAction), true)
  // The poll was asked first and answered last: it holds the older state.
  assert.equal(reads.current(poll), false)
  assert.equal(reads.current(reads.ask()), true)
})
