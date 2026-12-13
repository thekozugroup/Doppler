import assert from 'node:assert/strict'
import { test } from 'node:test'

import { safeNext } from '../lib/redirect.ts'

test('safeNext keeps paths on this site', () => {
  assert.equal(safeNext('/'), '/')
  assert.equal(safeNext('/sync'), '/sync')
  assert.equal(safeNext('/settings?tab=a#b'), '/settings?tab=a#b')
})

test('safeNext refuses anything that can leave this site', () => {
  for (const next of [
    '',
    'sync',
    'https://example.com',
    '//example.com',
    '/\\example.com',
    '\\\\example.com',
    '/a\\b',
    '/\t/example.com',
    '/a\nb',
  ])
    assert.equal(safeNext(next), '/', JSON.stringify(next))
})
