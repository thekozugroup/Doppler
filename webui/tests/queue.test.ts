import assert from 'node:assert/strict'
import { test } from 'node:test'

import { nextQueued } from '../lib/queue.ts'

test('takes the first queued id and keeps the others in order', () => {
  assert.deepEqual(nextQueued(['a', 'b', 'c'], new Set(['a', 'b', 'c'])), {
    next: 'a',
    rest: ['b', 'c'],
  })
})

test('drops ids that are no longer present', () => {
  assert.deepEqual(nextQueued(['gone', 'b'], new Set(['b'])), { next: 'b', rest: [] })
})

test('an empty or fully removed queue gives nothing', () => {
  assert.deepEqual(nextQueued([], new Set(['a'])), { next: undefined, rest: [] })
  assert.deepEqual(nextQueued(['gone'], new Set()), { next: undefined, rest: [] })
})
