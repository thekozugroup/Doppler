import assert from 'node:assert/strict'
import { test } from 'node:test'

import { formatEvery, formatInterval } from '../lib/format.ts'

test('formatInterval reads as words at every boundary', () => {
  const cases: [number, string][] = [
    [0, 'Not set'],
    [1, '1 second'],
    [59, '59 seconds'],
    [60, '1 minute'],
    [900, '15 minutes'],
    [3570, '1 hour'],
    [3599, '1 hour'],
    [3600, '1 hour'],
    [3601, '1 hour'],
    [5400, '1.5 hours'],
    [7200, '2 hours'],
    [86399, '1 day'],
    [86400, '1 day'],
    [90000, '1 day'],
    [129600, '1.5 days'],
    [604800, '7 days'],
  ]
  for (const [seconds, text] of cases) assert.equal(formatInterval(seconds), text, String(seconds))
})

test('formatEvery reads inside a sentence', () => {
  assert.equal(formatEvery(3600), 'every hour')
  assert.equal(formatEvery(900), 'every 15 minutes')
  assert.equal(formatEvery(7200), 'every 2 hours')
  assert.equal(formatEvery(604800), 'every week')
})
