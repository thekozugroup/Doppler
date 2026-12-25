import { test } from 'node:test'
import assert from 'node:assert/strict'
import fsp from 'fs/promises'
import os from 'os'
import path from 'path'
import {
  atomicWriteJson,
  atomicWriteText,
  configMessage,
  readConfigObject,
  readConfigText,
  readJson,
  readTextTail,
  withFileLock,
} from '../lib/fsx.ts'
import { errorDetail } from '../lib/utils.ts'

test('only safe file recovery instructions and known error codes reach the client', async () => {
  const dir = await tmpDir()
  const file = path.join(dir, 'settings.json')
  const fallback = 'Check folder permissions.'
  const privateText = 'sample-private-content'
  const raw = new Error(privateText)
  assert.equal(configMessage(raw, fallback), fallback)
  assert.equal(errorDetail(raw), undefined)
  assert.equal(errorDetail(new SyntaxError(privateText)), 'Invalid JSON.')
  assert.equal(errorDetail(Object.assign(raw, { code: 'EACCES' })), 'EACCES')
  for (const [bad, guide] of [
    [Buffer.from('{"key":"' + privateText), 'Restore a valid backup'],
    [Buffer.from([0xff]), 'UTF-8'],
  ] as const) {
    await fsp.writeFile(file, bad)
    await assert.rejects(readConfigObject(file, {}), (error) => {
      const message = configMessage(error, fallback)
      return message.includes(guide) && !message.includes(privateText) && !message.includes(dir)
    })
  }
  await fsp.symlink(file, path.join(dir, 'link'))
  await assert.rejects(readConfigText(path.join(dir, 'link')), /regular file/)
  await assert.rejects(readConfigText(dir), /regular file/)
})

async function tmpDir(): Promise<string> {
  return fsp.mkdtemp(path.join(os.tmpdir(), 'gamdl-fsx-'))
}

test('readJson returns the fallback for a missing file', async () => {
  const dir = await tmpDir()
  assert.deepEqual(await readJson(path.join(dir, 'nope.json'), { a: 1 }), { a: 1 })
})

test('readJson tolerates a corrupt file', async () => {
  const dir = await tmpDir()
  const file = path.join(dir, 'corrupt.json')
  await fsp.writeFile(file, '{"truncated": tru', 'utf-8')
  assert.deepEqual(await readJson(file, []), [])
  await fsp.writeFile(file, Buffer.from([0xff, 0xfe, 0x00]))
  assert.equal(await readJson(file, 'fallback'), 'fallback')
})

test('atomicWriteJson round-trips and leaves no temp files behind', async () => {
  const dir = await tmpDir()
  const file = path.join(dir, 'data.json')
  const payload = { url: 'https://example.com', n: 3, nested: { ok: true } }
  await atomicWriteJson(file, payload)
  assert.equal((await fsp.stat(file)).mode & 0o777, 0o600)
  assert.deepEqual(await readJson(file, null), payload)
  const leftovers = (await fsp.readdir(dir)).filter((name) => name.endsWith('.tmp'))
  assert.deepEqual(leftovers, [])
})

test('atomicWriteText creates parent directories and honors mode', async () => {
  const dir = await tmpDir()
  const file = path.join(dir, 'deep', 'nested', 'file.txt')
  await atomicWriteText(file, 'hello\n', 0o600)
  assert.equal(await fsp.readFile(file, 'utf-8'), 'hello\n')
  const stat = await fsp.stat(file)
  assert.equal(stat.mode & 0o777, 0o600)
})

test('private text and JSON stay owner-only when a file is updated', async () => {
  const folder = await tmpDir()
  for (const name of ['settings.json', 'mcp.json', 'playlists.txt']) {
    const file = path.join(folder, name)
    await fsp.writeFile(file, '', { mode: 0o600 })
    if (name.endsWith('.json')) await atomicWriteJson(file, { value: true })
    else await atomicWriteText(file, 'playlist')
    assert.equal((await fsp.stat(file)).mode & 0o777, 0o600)
  }
})

test('a write that replaces an existing file never exposes a partial state', async () => {
  const dir = await tmpDir()
  const file = path.join(dir, 'swap.json')
  await atomicWriteJson(file, { generation: 0 })
  // Interleave writers and readers; every read must parse as complete JSON.
  const writes = Array.from({ length: 20 }, (_, i) => atomicWriteJson(file, { generation: i + 1 }))
  const reads = Array.from({ length: 20 }, async () => {
    const seen = await readJson<{ generation: number } | null>(file, null)
    assert.notEqual(seen, null)
    assert.equal(typeof seen!.generation, 'number')
  })
  await Promise.all([...writes, ...reads])
})

test('withFileLock serialises read-modify-write cycles', async () => {
  const dir = await tmpDir()
  const file = path.join(dir, 'counter.json')
  await atomicWriteJson(file, { count: 0 })

  const bump = () =>
    withFileLock(file, async () => {
      const data = await readJson<{ count: number }>(file, { count: 0 })
      // Yield so unserialised writers would interleave and lose updates.
      await new Promise((resolve) => setTimeout(resolve, 5))
      await atomicWriteJson(file, { count: data.count + 1 })
    })

  await Promise.all(Array.from({ length: 10 }, bump))
  assert.deepEqual(await readJson(file, null), { count: 10 })
})

test('withFileLock breaks a stale lock instead of hanging forever', async () => {
  const dir = await tmpDir()
  const file = path.join(dir, 'stale.json')
  const lock = file + '.lock'
  await fsp.writeFile(lock, '999999 long-dead\n', 'utf-8')
  const past = new Date(Date.now() - 120_000)
  await fsp.utimes(lock, past, past)

  const started = Date.now()
  await withFileLock(file, async () => {
    await atomicWriteJson(file, { recovered: true })
  })
  assert.ok(Date.now() - started < 5000, 'stale lock should be broken quickly')
  assert.deepEqual(await readJson(file, null), { recovered: true })
})

test('withFileLock releases on error', async () => {
  const dir = await tmpDir()
  const file = path.join(dir, 'oops.json')
  await assert.rejects(
    withFileLock(file, async () => {
      throw new Error('boom')
    }),
    /boom/,
  )
  // The lockfile must be gone, so the next writer does not wait for staleness.
  await assert.rejects(fsp.stat(file + '.lock'), /ENOENT/)
})

test('readTextTail returns the last N lines and null for a missing file', async () => {
  const dir = await tmpDir()
  const file = path.join(dir, 'log.txt')
  assert.equal(await readTextTail(file, 50), null)

  const lines = Array.from({ length: 500 }, (_, i) => `line ${i + 1}`)
  await fsp.writeFile(file, lines.join('\n') + '\n', 'utf-8')
  const tail = await readTextTail(file, 3)
  assert.equal(tail, 'line 498\nline 499\nline 500')

  const everything = await readTextTail(file, 5000)
  assert.equal(everything!.split('\n').length, 500)
})

test('readWholeTail leaves out a line still being written', async () => {
  const { readWholeTail } = await import('../lib/fsx.ts')
  const dir = await tmpDir()
  const file = path.join(dir, 'log')
  assert.equal(await readWholeTail(file, 10), null)
  await fsp.writeFile(file, '')
  assert.deepEqual(await readWholeTail(file, 10), { text: '', end: 0 })
  await fsp.writeFile(file, 'one\ntwo\nthr')
  assert.deepEqual(await readWholeTail(file, 10), { text: 'one\ntwo', end: 8 })
  assert.deepEqual(await readWholeTail(file, 1), { text: 'two', end: 8 })
  await fsp.writeFile(file, 'no newline yet')
  assert.deepEqual(await readWholeTail(file, 10), { text: '', end: 0 })
  await fsp.writeFile(file, 'é\nb\n')
  assert.deepEqual(await readWholeTail(file, 10), { text: 'é\nb', end: 5 })
})

test('wholeLines frames only complete lines', async () => {
  const { wholeLines } = await import('../lib/fsx.ts')
  assert.equal(wholeLines(Buffer.from('partial'), 100), null)
  assert.deepEqual(wholeLines(Buffer.from('a\nb\npart'), 100), { text: 'a\nb', bytes: 4 })
  assert.deepEqual(wholeLines(Buffer.from('\n'), 100), { text: '', bytes: 1 })
  assert.deepEqual(wholeLines(Buffer.from('abcd'), 4), { text: 'abcd', bytes: 4 })
})

test('a tail starting inside a long line never gives just the secret at its end', async () => {
  const file = path.join(await tmpDir(), 'log')
  await fsp.writeFile(file, 'password=' + 'x'.repeat(2000) + 'sample-private')
  assert.equal(await readTextTail(file, 1), '')
})
