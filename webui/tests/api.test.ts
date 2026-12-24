import assert from 'node:assert/strict'
import { test } from 'node:test'

import { actionError, ApiError, outcomeUnknown, ShownError, whileRetrying } from '../lib/api.ts'

test('actionError says what did not happen, then why', () => {
  const what = 'The playlist was not removed.'
  // No answer at all.
  assert.equal(
    actionError(new ApiError('The web UI cannot be reached.', 0), what),
    'The playlist was not removed. The web UI cannot be reached.',
  )
  // An error answer without a reason of its own.
  assert.equal(
    actionError(
      new ApiError('The server answered with an error (502). Try again.', 502, undefined, true),
      what,
    ),
    'The playlist was not removed. Try again.',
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
    'The playlist was not removed. Something other than the web UI answered.',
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
  assert.equal(outcomeUnknown(new TypeError('x is undefined')), true)
})
