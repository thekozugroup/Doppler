import { after, afterEach, test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const config = await fs.mkdtemp(path.join(os.tmpdir(), 'gamdl-oauth-'))
process.env.CONFIG_DIR = config
process.env.GOOGLE_CLIENT_ID = 'test-client'
process.env.GOOGLE_CLIENT_SECRET = 'test-secret'
process.env.WEBUI_BASE_URL = 'http://localhost:3000'
const { beginOAuth, finishOAuth } = await import('../lib/bridge/oauth.ts')
const { readCredentials, saveCredentials, locked } = await import(
  '../lib/bridge/storage.ts'
)
const { refreshYoutube } = await import('../lib/bridge/providers.ts')
const originalFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = originalFetch
})
after(async () => {
  await fs.rm(config, { recursive: true, force: true })
})

test('OAuth exchanges its PKCE verifier and stores a private refreshable session', async () => {
  const flow = beginOAuth()
  const state = new URL(flow.url).searchParams.get('state')!
  const session = JSON.parse(
    Buffer.from(flow.cookie, 'base64url').toString('utf8'),
  )
  globalThis.fetch = async (input, init) => {
    assert.equal(String(input), 'https://oauth2.googleapis.com/token')
    const body = new URLSearchParams(String(init?.body))
    assert.equal(body.get('code_verifier'), session.verifier)
    assert.equal(body.get('code'), 'test-code')
    assert.equal(body.get('grant_type'), 'authorization_code')
    return Response.json({
      access_token: 'test-access',
      refresh_token: 'test-refresh',
      expires_in: 3600,
    })
  }
  await finishOAuth('test-code', state, flow.cookie)
  const saved = (await readCredentials()).youtube!
  assert.equal(saved.accessToken, 'test-access')
  assert.equal(saved.refreshToken, 'test-refresh')
  assert.ok(saved.expiresAt > Date.now() + 3500_000)
  assert.equal(
    (await fs.stat(path.join(config, 'bridge/credentials.json'))).mode & 0o777,
    0o600,
  )
})

test('OAuth refuses expired, future, malformed and missing-timestamp sessions before exchanging', async () => {
  const flow = beginOAuth()
  const state = new URL(flow.url).searchParams.get('state')!
  const session = JSON.parse(
    Buffer.from(flow.cookie, 'base64url').toString('utf8'),
  )
  let requests = 0
  globalThis.fetch = async () => {
    requests++
    throw new Error('Should not request a token')
  }
  for (const value of [
    null,
    {},
    { ...session, at: Date.now() - 700_000 },
    { ...session, at: Date.now() + 120_000 },
    { ...session, at: undefined },
    { ...session, verifier: 'bad' },
  ]) {
    const cookie = Buffer.from(JSON.stringify(value)).toString('base64url')
    await assert.rejects(
      finishOAuth('test-code', state, cookie),
      /session expired/,
    )
  }
  assert.equal(requests, 0)
})

test('invalid OAuth responses do not expose their body or overwrite an existing account', async () => {
  await saveCredentials({
    youtube: {
      accessToken: 'keep-access',
      refreshToken: 'keep-refresh',
      expiresAt: 1,
    },
  })
  const flow = beginOAuth()
  const state = new URL(flow.url).searchParams.get('state')!
  globalThis.fetch = async () =>
    new Response('private-provider-response-that-must-not-leak', {
      status: 200,
    })
  await assert.rejects(
    finishOAuth('test-code', state, flow.cookie),
    (error) => {
      assert.match((error as Error).message, /unreadable sign-in response/)
      assert.doesNotMatch((error as Error).message, /private-provider/)
      return true
    },
  )
  globalThis.fetch = async () =>
    Response.json({ access_token: 'invalid-session', expires_in: -10 })
  await assert.rejects(
    finishOAuth('test-code', state, flow.cookie),
    /did not provide a session/,
  )
  assert.equal((await readCredentials()).youtube?.accessToken, 'keep-access')
})

test('refresh preserves the refresh token and rejects malformed sessions without replacing credentials', async () => {
  await saveCredentials({
    youtube: {
      accessToken: 'expired',
      refreshToken: 'test-refresh',
      expiresAt: 1,
    },
  })
  globalThis.fetch = async (_input, init) => {
    const body = new URLSearchParams(String(init?.body))
    assert.equal(body.get('refresh_token'), 'test-refresh')
    assert.equal(body.get('grant_type'), 'refresh_token')
    return Response.json({ access_token: 'new-access', expires_in: 3600 })
  }
  await locked(async () => {
    await refreshYoutube()
  })
  assert.equal((await readCredentials()).youtube?.refreshToken, 'test-refresh')
  await saveCredentials({
    youtube: {
      accessToken: 'expired',
      refreshToken: 'test-refresh',
      expiresAt: 1,
    },
  })
  globalThis.fetch = async () => Response.json({ expires_in: 3600 })
  await assert.rejects(
    locked(async () => refreshYoutube()),
    /did not renew the YouTube Music session/,
  )
  assert.equal((await readCredentials()).youtube?.accessToken, 'expired')
})
