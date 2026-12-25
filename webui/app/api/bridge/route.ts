import { randomUUID } from 'node:crypto'
import { NextResponse } from 'next/server'
import { readBody } from '@/lib/body'
import {
  acceptMatch,
  applyPlan,
  compare,
  findReplacements,
  keepIssue,
  previewPair,
  readStateSettled,
  repairIssue,
  resolveMatch,
  searchMatch,
  skipMatch,
} from '@/lib/bridge/engine'
import {
  AI_PRESETS,
  aiStatus,
  listModels,
  readAi,
  saveAi,
  testAi,
  validBaseUrl,
} from '@/lib/bridge/ai'
import { normalizeUrl } from '@/lib/apple-music'
import { addPlaylistUrl, writeNameCacheEntry } from '@/lib/store'
import { AppleProvider, providerFor } from '@/lib/bridge/providers'
import { explain, parseAction, reasonOf } from '@/lib/bridge/errors'
import { jsonWithEtag } from '@/lib/etag'
import { secureCookie } from '@/lib/redirect'
import { beginOAuth, OAUTH_COOKIE, OAUTH_COOKIE_PATH } from '@/lib/bridge/oauth'
import {
  changeOptions,
  disconnect,
  locked,
  readCredentials,
  readMemory,
  readQuota,
  readRules,
  readState,
  removeMemory,
  saveCredentials,
  saveRules,
  saveState,
  runningCheck,
} from '@/lib/bridge/storage'
import { autoFrom } from '@/lib/bridge/options'
import { otherProvider, type Pair, type Provider } from '@/lib/bridge/types'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 300
const validProvider = (value: unknown): value is Provider =>
  value === 'apple' || value === 'youtube'
/** Hand the pair's Apple playlist to the downloader. Returns its URL. */
async function linkDownload(pair: Pair, url: string | undefined): Promise<string> {
  if (!url)
    throw new Error(
      'Apple Music did not give this playlist an address the downloader can use. Share the playlist in Apple Music, then add its link with Add playlist.',
    )
  // The same playlist can be listed under another storefront's address. The
  // downloader finds a playlist by the address in its list, so that one is kept.
  const listed = (await addPlaylistUrl(url)).duplicate ?? url
  const name = pair.source === 'apple' ? pair.sourceName : pair.destinationName
  await writeNameCacheEntry(listed, { name })
  return normalizeUrl(listed)
}
const json = (value: unknown, status = 200) =>
  NextResponse.json(value, { status, headers: { 'Cache-Control': 'no-store' } })
export async function GET(request: Request) {
  const query = new URL(request.url).searchParams
  try {
    const service = query.get('playlists')
    if (service) {
      if (!validProvider(service)) return json({ error: 'Choose a supported music service.' }, 400)
      return json(await locked(async () => (await providerFor(service)).listPlaylists()))
    }
    const compared = query.get('compare')
    if (compared) {
      // Tracks the person left out of this sync are shown as on one playlist only.
      const pair = (await readState()).pairs.find((item) => item.id === compared)
      return jsonWithEtag(request, compare(await readMemory(compared), pair?.skipped))
    }
    const [state, credentials, ai, rules, quota, checking] = await Promise.all([
      // Changes an interrupted apply left behind are shown as a failed apply.
      readStateSettled(),
      readCredentials(),
      readAi(),
      readRules(),
      readQuota(),
      runningCheck(),
    ])
    // Polled every 15 seconds, and every 3 during a check: answered with an ETag, so an unchanged state costs
    // a 304 and no body, the constant `presets` list included.
    return jsonWithEtag(request, {
      ...state,
      pairs: state.pairs.map((pair) =>
        pair.downloadUrl ? { ...pair, downloadUrl: normalizeUrl(pair.downloadUrl) } : pair,
      ),
      checking,
      ai: aiStatus(ai),
      rules,
      youtubeQuota: quota,
      presets: AI_PRESETS,
      connections: {
        apple: Boolean(credentials.apple),
        youtube: Boolean(credentials.youtube),
      },
      youtubeConfigured: Boolean(
        process.env.GOOGLE_CLIENT_ID &&
        process.env.GOOGLE_CLIENT_SECRET &&
        process.env.WEBUI_BASE_URL,
      ),
    })
  } catch (error) {
    return json(
      {
        error: explain(
          error,
          query.has('playlists')
            ? 'Your playlists could not be loaded. Select Reload playlists.'
            : query.has('compare')
              ? 'The comparison could not be loaded. Try again.'
              : 'Playlist sync could not be loaded. Try again.',
        ),
      },
      400,
    )
  }
}
export async function POST(request: Request) {
  try {
    let raw: string
    try {
      raw = await readBody(request, 30_000)
    } catch {
      return json(
        { error: 'That request is too large to accept. Reload the page, then try again.' },
        413,
      )
    }
    const body = parseAction(raw)
    if (!body)
      return json(
        {
          error:
            'The web UI sent a request that could not be read. Reload the page, then try again.',
        },
        400,
      )
    const id = typeof body.id === 'string' ? body.id : ''
    switch (body.action) {
      case 'connect-youtube': {
        const flow = beginOAuth()
        const response = json({ url: flow.url })
        response.cookies.set(OAUTH_COOKIE, flow.cookie, {
          httpOnly: true,
          sameSite: 'lax',
          secure: secureCookie(
            process.env.WEBUI_BASE_URL,
            request.headers.get('x-forwarded-proto'),
          ),
          path: OAUTH_COOKIE_PATH,
          maxAge: 600,
        })
        return response
      }
      case 'connect-apple': {
        if (
          typeof body.developerToken !== 'string' ||
          typeof body.userToken !== 'string' ||
          !body.developerToken.trim() ||
          !body.userToken.trim()
        )
          throw new Error(
            'Apple Music authorization did not return both tokens. Try connecting again.',
          )
        const apple = {
          developerToken: body.developerToken,
          userToken: body.userToken,
          storefront: 'us',
        }
        await new AppleProvider(apple).verify()
        await locked(async () => {
          const credentials = await readCredentials()
          credentials.apple = apple
          await saveCredentials(credentials)
        })
        return json({ connected: true })
      }
      case 'disconnect':
        if (!validProvider(body.provider)) throw new Error('Choose a supported music service.')
        await disconnect(body.provider)
        return json({ disconnected: true })
      case 'create': {
        if (
          !validProvider(body.source) ||
          typeof body.sourceId !== 'string' ||
          typeof body.destinationId !== 'string' ||
          !body.sourceId ||
          !body.destinationId
        )
          throw new Error('Choose a playlist for each service.')
        const source = body.source
        const auto = autoFrom(body.auto ?? null)
        if ('error' in auto) return json({ error: auto.error }, 400)
        const createdId = randomUUID()
        await locked(async () => {
          const state = await readState()
          const [sources, destinations] = await Promise.all([
            (await providerFor(source)).listPlaylists(),
            (await providerFor(otherProvider(source))).listPlaylists(),
          ])
          const from = sources.find((p) => p.id === body.sourceId)
          const to = destinations.find((p) => p.id === body.destinationId && p.editable)
          if (!from || !to)
            throw new Error(
              'One of those playlists is no longer in your account, or cannot be edited. Reload the playlists and choose again.',
            )
          // One writer per destination prevents ping-pong and conflicting mirrors.
          if (
            state.pairs.some(
              (p) =>
                (p.source === source && p.destinationId === to.id) ||
                (p.source !== source && (p.sourceId === to.id || p.destinationId === from.id)),
            )
          )
            throw new Error(
              'One of these playlists is already synced in a way that conflicts with this. Remove that sync first.',
            )
          const pair: Pair = {
            id: createdId,
            name: from.name,
            source,
            sourceId: from.id,
            destinationId: to.id,
            sourceName: from.name,
            destinationName: to.name,
            mode: body.mode === 'mirror' ? 'mirror' : 'add',
            interval: 3600,
            enabled: true,
            auto: auto.auto,
            eraCheck: body.eraCheck !== false,
          }
          const cover = (source === 'apple' ? from : to).artwork || from.artwork || to.artwork
          if (cover) pair.artwork = cover
          if (body.download === true)
            pair.downloadUrl = await linkDownload(pair, (source === 'apple' ? from : to).url)
          state.pairs.push(pair)
          await saveState(state)
        })
        // The id lets the page start the first check straight away.
        return json({ created: true, id: createdId }, 201)
      }
      case 'remove':
      case 'toggle':
        await locked(async () => {
          const state = await readState()
          const pair = state.pairs.find((p) => p.id === id)
          if (!pair) throw new Error('That sync no longer exists. Reload the page.')
          if (body.action === 'toggle') pair.enabled = !pair.enabled
          else {
            state.pairs = state.pairs.filter((p) => p.id !== id)
            state.plans = state.plans.filter((p) => p.pairId !== id)
            await removeMemory(id)
          }
          await saveState(state)
        })
        return json({ saved: true })
      case 'update': {
        // `null` turns automation off. Anything else unknown is refused, not read as off.
        const auto = 'auto' in body ? autoFrom(body.auto) : undefined
        if (auto && 'error' in auto) return json({ error: auto.error }, 400)
        const cleared = await locked(async () => {
          const state = await readState()
          const pair = state.pairs.find((p) => p.id === id)
          if (!pair) throw new Error('That sync no longer exists. Reload the page.')
          // Such a change makes the last check untrue: its preview goes, and
          // the sync is marked until it is checked again.
          const discarded = changeOptions(state, pair, () => {
            if (body.mode === 'add' || body.mode === 'mirror') pair.mode = body.mode
            if (auto) pair.auto = auto.auto
            if (typeof body.eraCheck === 'boolean') pair.eraCheck = body.eraCheck
            if (body.clearSkipped === true) delete pair.skipped
            if (body.clearAccepted === true) delete pair.accepted
          })
          if (body.download === true && !pair.downloadUrl) {
            const appleId = pair.source === 'apple' ? pair.sourceId : pair.destinationId
            const playlist = (await (await providerFor('apple')).listPlaylists()).find(
              (item) => item.id === appleId,
            )
            pair.downloadUrl = await linkDownload(pair, playlist?.url)
          } else if (body.download === false) delete pair.downloadUrl
          await saveState(state)
          return discarded
        })
        // `cleared`: the change made the last check untrue, so the changes it
        // listed are gone and the sync is marked until it is checked again.
        return json({ saved: true, cleared })
      }
      case 'accept':
      case 'skip': {
        if (typeof body.sourceId !== 'string') throw new Error('Choose a track.')
        const index = Number.isInteger(body.index) ? (body.index as number) : undefined
        return json(
          await (body.action === 'accept' ? acceptMatch : skipMatch)(id, body.sourceId, index),
        )
      }
      case 'find-replacements':
      case 'keep': {
        if (typeof body.issueId !== 'string') throw new Error('Choose a track.')
        return json(
          body.action === 'keep'
            ? await keepIssue(id, body.issueId)
            : await findReplacements(
                id,
                body.issueId,
                undefined,
                typeof body.query === 'string' ? body.query : undefined,
              ),
        )
      }
      case 'search': {
        if (typeof body.sourceId !== 'string') throw new Error('Choose a track.')
        return json(
          await searchMatch(
            id,
            body.sourceId,
            Number.isInteger(body.index) ? (body.index as number) : undefined,
            typeof body.query === 'string' ? body.query : undefined,
          ),
        )
      }
      case 'rules-save': {
        // Rules change what every check decides, so no check may be running.
        // Saving discards the previews made under the old rules.
        const rules = await locked(() => saveRules(body.rules))
        return json({ rules })
      }
      case 'repair': {
        if (typeof body.issueId !== 'string' || typeof body.targetId !== 'string')
          throw new Error('Choose a replacement recording.')
        return json(await repairIssue(id, body.issueId, body.targetId))
      }
      case 'ai-save': {
        const saved = await saveAi({
          enabled: typeof body.enabled === 'boolean' ? body.enabled : undefined,
          preset: typeof body.preset === 'string' ? body.preset : undefined,
          baseUrl: typeof body.baseUrl === 'string' ? body.baseUrl : undefined,
          model: typeof body.model === 'string' ? body.model : undefined,
          apiKey: typeof body.apiKey === 'string' ? body.apiKey : undefined,
          clearKey: body.clearKey === true,
        })
        return json(aiStatus(saved))
      }
      case 'ai-test':
      case 'ai-models': {
        // Test what is in the form, falling back to the saved key, so a
        // setup can be tried before it is saved.
        const saved = await readAi()
        const config = {
          ...saved,
          baseUrl: typeof body.baseUrl === 'string' ? validBaseUrl(body.baseUrl) : saved.baseUrl,
          model: typeof body.model === 'string' ? body.model.trim() : saved.model,
          apiKey:
            typeof body.apiKey === 'string' && body.apiKey.trim()
              ? body.apiKey.trim()
              : // A saved key is only ever sent back to the endpoint it was saved for.
                typeof body.baseUrl === 'string' && validBaseUrl(body.baseUrl) !== saved.baseUrl
                ? ''
                : saved.apiKey,
        }
        if (!config.baseUrl) throw new Error('Enter the base URL first.')
        if (body.action === 'ai-models') return json({ models: await listModels(config) })
        if (!config.model) throw new Error('Enter a model name first.')
        return json({ message: await testAi(config) })
      }
      case 'preview':
        return json(await previewPair(id))
      case 'resolve':
        if (typeof body.sourceId !== 'string' || typeof body.targetId !== 'string')
          throw new Error('Choose a recording.')
        return json(
          await resolveMatch(
            id,
            body.sourceId,
            body.targetId,
            Number.isInteger(body.index) ? (body.index as number) : undefined,
          ),
        )
      case 'apply':
        return json({ applied: true, ...(await applyPlan(id)) })
      default:
        return json(
          { error: 'The web UI did not recognise that request. Reload the page, then try again.' },
          400,
        )
    }
  } catch (error) {
    const reason = reasonOf(error)
    if (reason) return json({ error: reason }, 400)
    // Nothing to tell the person but that it failed. The page then says which
    // action did not happen; the cause goes to the container log.
    console.error('Playlist sync action failed:', error)
    return json({}, 500)
  }
}
