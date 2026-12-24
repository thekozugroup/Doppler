import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, beforeEach, test } from 'node:test'

const dir = await mkdtemp(path.join(tmpdir(), 'control-'))
process.env.CONFIG_DIR = dir
const { requestSync } = await import('../lib/control.ts')
const file = path.join(dir, 'control', 'sync-now')
const waiting = async () => JSON.parse(await readFile(file, 'utf-8'))

beforeEach(() => rm(file, { force: true }))
after(() => rm(dir, { recursive: true, force: true }))

test('playlists asked for one after the other are all in the request', async () => {
  await requestSync(['a'])
  await requestSync(['b'])
  await requestSync(['a', ' '])
  assert.deepEqual(await waiting(), { urls: ['a', 'b'] })
})

test('requests at the same moment do not replace each other', async () => {
  const urls = Array.from({ length: 12 }, (_, index) => `p${index}`)
  await Promise.all(urls.map((url) => requestSync([url])))
  assert.deepEqual((await waiting()).urls.sort(), urls.sort())
})

test('a request for every playlist covers the others, before or after them', async () => {
  await requestSync(['a'])
  await requestSync()
  assert.deepEqual(await waiting(), {})
  await requestSync(['b'])
  assert.deepEqual(await waiting(), {})
})

test('a waiting file is read as the downloader reads it', async () => {
  await requestSync(['a'])
  // `touch config/control/sync-now` asks for every playlist.
  for (const text of ['', 'not json', '{"urls": []}', '[]', 'null']) {
    await writeFile(file, text)
    await requestSync(['b'])
    assert.deepEqual(await waiting(), {}, text)
  }
})
