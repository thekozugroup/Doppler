import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const config = await fs.mkdtemp(path.join(os.tmpdir(), 'doppler-account-'))
process.env.CONFIG_DIR = config
after(() => fs.rm(config, { recursive: true, force: true }))
const { readDownloadAccount } = await import('../lib/store.ts')
const { DOWNLOAD_ACCOUNT_FILE } = await import('../lib/paths.ts')

test('a legacy export and a device file are not evidence of a completed sign-in', async () => {
  const old = path.join(config, 'cookies.txt')
  await fs.writeFile(old, 'legacy')
  await fs.mkdir(path.join(config, '.gamdl'))
  const file = path.join(config, '.gamdl', 'apple-auth.json')
  await fs.writeFile(file, 'private')
  assert.equal(await readDownloadAccount(), 'required')
  assert.equal(await fs.readFile(old, 'utf8'), 'legacy')
  assert.equal(await fs.readFile(file, 'utf8'), 'private')
})

test('status is an allowlisted value with no account details', async () => {
  for (const state of ['required', 'expired', 'unavailable', 'signed-in']) {
    await fs.writeFile(DOWNLOAD_ACCOUNT_FILE, JSON.stringify({ state, token: 'private-value' }))
    assert.equal(await readDownloadAccount(), state)
  }
})

test('a damaged or unexpected status never implies sign-in', async () => {
  for (const input of ['', '{', '[]', 'null', '{"state":true}', '{"state":"private-value"}']) {
    await fs.writeFile(DOWNLOAD_ACCOUNT_FILE, input)
    assert.equal(await readDownloadAccount(), 'required')
  }
})
