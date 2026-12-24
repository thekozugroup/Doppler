import assert from 'node:assert/strict'
import test from 'node:test'
import { linesWith } from '../lib/log.ts'

test('a search of the log ignores case, and an empty one leaves every line', () => {
  const lines = ['gamdl | Rock | Error: stopped', 'gamdl | Jazz | fine']
  assert.deepEqual(linesWith(lines, 'ERROR:'), [lines[0]])
  assert.deepEqual(linesWith(lines, 'jazz | '), [lines[1]])
  assert.deepEqual(linesWith(lines, 'nothing'), [])
  assert.deepEqual(linesWith(lines, '  '), lines)
})
