import assert from 'node:assert/strict'
import { test } from 'node:test'

import { applyFailed } from '../lib/bridge/outcome.ts'

test('a reason on the saved changes alone is a failed apply', () => {
  assert.equal(applyFailed({}, { state: 'failed', error: 'A playlist has changed.' }), true)
})

test('the same reason on the pair and its changes is a failed apply', () => {
  assert.equal(applyFailed({ error: 'Stopped.' }, { state: 'failed', error: 'Stopped.' }), true)
})

test('a reason on the pair alone, or a different one, is a failed check', () => {
  assert.equal(applyFailed({ error: 'Session expired.' }, undefined), false)
  assert.equal(
    applyFailed({ error: 'Session expired.' }, { state: 'failed', error: 'Stopped.' }),
    false,
  )
})

test('changes still waiting for review have not failed to apply', () => {
  assert.equal(applyFailed({}, { state: 'pending', error: 'Verifier was not used.' }), false)
  assert.equal(applyFailed({}, { state: 'applied' }), false)
})
