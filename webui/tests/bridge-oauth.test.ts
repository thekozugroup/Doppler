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
const { readCredentials, saveCredentials, locked } = await import('../lib/bridge/storage.ts')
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
  const session = JSON.parse(Buffer.from(flow.cookie, 'base64url').toString('utf8'))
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
  assert.equal((await fs.stat(path.join(config, 'bridge/credentials.json'))).mode & 0o777, 0o600)
})

test('OAuth refuses expired, future, malformed and missing-timestamp sessions before exchanging', async () => {
  const flow = beginOAuth()
  const state = new URL(flow.url).searchParams.get('state')!
  const session = JSON.parse(Buffer.from(flow.cookie, 'base64url').toString('utf8'))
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
    await assert.rejects(finishOAuth('test-code', state, cookie), /session expired/)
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
  await assert.rejects(finishOAuth('test-code', state, flow.cookie), (error) => {
    assert.match((error as Error).message, /unreadable sign-in response/)
    assert.doesNotMatch((error as Error).message, /private-provider/)
    return true
  })
  globalThis.fetch = async () => Response.json({ access_token: 'invalid-session', expires_in: -10 })
  await assert.rejects(finishOAuth('test-code', state, flow.cookie), /did not provide a session/)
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

test('a session is renewed a minute before it runs out, and not while it lasts longer', async () => {
  let asked = 0
  globalThis.fetch = async () => {
    asked++
    return Response.json({ access_token: 'renewed', expires_in: 3600 })
  }
  const session = (left: number) => ({
    youtube: { accessToken: 'old', refreshToken: 'refresh', expiresAt: Date.now() + left },
  })
  await saveCredentials(session(90_000))
  assert.equal((await refreshYoutube()).accessToken, 'old')
  await saveCredentials(session(30_000))
  assert.equal((await refreshYoutube()).accessToken, 'renewed')
  assert.equal(asked, 1)
})

test('what a person does to the connection while Google renews it is not undone', async () => {
  const apple = { developerToken: 'd', userToken: 'u', storefront: 'us' }
  const old = { accessToken: 'old', refreshToken: 'first', expiresAt: 0 }
  const during = async (change: () => Promise<void>) => {
    globalThis.fetch = async () => {
      await change()
      return Response.json({ access_token: 'renewed', expires_in: 3600 })
    }
  }
  // Disconnected: no token is saved again, and the search is refused.
  await saveCredentials({ youtube: old })
  await during(() => saveCredentials({}))
  await assert.rejects(refreshYoutube(), /Connect YouTube Music first/)
  assert.deepEqual(await readCredentials(), {})
  // Signed in anew: the new session is used, and stays.
  const anew = { accessToken: 'new', refreshToken: 'second', expiresAt: Date.now() + 3_600_000 }
  await saveCredentials({ youtube: old })
  await during(() => saveCredentials({ youtube: anew }))
  assert.deepEqual(await refreshYoutube(), anew)
  assert.deepEqual((await readCredentials()).youtube, anew)
  // Apple Music connected meanwhile: both are kept.
  await saveCredentials({ youtube: old })
  await during(() => saveCredentials({ youtube: old, apple }))
  await refreshYoutube()
  const saved = await readCredentials()
  assert.deepEqual([saved.apple, saved.youtube?.accessToken], [apple, 'renewed'])
})

test('a sign-in that finishes while a check runs is kept', async () => {
  await saveCredentials({})
  const flow = beginOAuth()
  const state = new URL(flow.url).searchParams.get('state')!
  globalThis.fetch = async () =>
    Response.json({ access_token: 'during-check', refresh_token: 'r', expires_in: 3600 })
  await locked(() => finishOAuth('test-code', state, flow.cookie))
  assert.equal((await readCredentials()).youtube?.accessToken, 'during-check')
})

test('a sign-in waits for a lock that is held for a moment', async () => {
  await saveCredentials({})
  const flow = beginOAuth()
  const state = new URL(flow.url).searchParams.get('state')!
  globalThis.fetch = async () =>
    Response.json({ access_token: 'after', refresh_token: 'r', expires_in: 3600 })
  let during: unknown = 'not read'
  const held = locked(async () => {
    await new Promise((resolve) => setTimeout(resolve, 300))
    during = (await readCredentials()).youtube
  })
  await new Promise((resolve) => setTimeout(resolve, 30))
  await finishOAuth('test-code', state, flow.cookie)
  await held
  assert.equal(during, undefined)
  assert.equal((await readCredentials()).youtube?.accessToken, 'after')
})
