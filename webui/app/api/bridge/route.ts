import { randomUUID } from 'node:crypto'
import { NextResponse } from 'next/server'
import { applyPlan, previewPair, resolveMatch } from '@/lib/bridge/engine'
import { AppleProvider, providerFor } from '@/lib/bridge/providers'
import { beginOAuth, OAUTH_COOKIE, OAUTH_COOKIE_PATH } from '@/lib/bridge/oauth'
import {
  disconnect,
  locked,
  readCredentials,
  readState,
  saveCredentials,
  saveState,
} from '@/lib/bridge/storage'
import { otherProvider, type Pair, type Provider } from '@/lib/bridge/types'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 300
const validProvider = (value: unknown): value is Provider =>
  value === 'apple' || value === 'youtube'
const json = (value: unknown, status = 200) =>
  NextResponse.json(value, { status, headers: { 'Cache-Control': 'no-store' } })
export async function GET(request: Request) {
  try {
    const service = new URL(request.url).searchParams.get('playlists')
    if (service) {
      if (!validProvider(service))
        return json({ error: 'Choose a supported music service.' }, 400)
      return json(
        await locked(async () => (await providerFor(service)).listPlaylists()),
      )
    }
    const [state, credentials] = await Promise.all([
      readState(),
      readCredentials(),
    ])
    return json({
      ...state,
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
        error:
          error instanceof Error ? error.message : 'Could not load music sync.',
      },
      400,
    )
  }
}
export async function POST(request: Request) {
  try {
    const raw = await request.text()
    if (raw.length > 30_000)
      return json({ error: 'Request is too large.' }, 413)
    const body = JSON.parse(raw) as Record<string, unknown>
    const id = typeof body.id === 'string' ? body.id : ''
    switch (body.action) {
      case 'connect-youtube': {
        const flow = beginOAuth()
        const response = json({ url: flow.url })
        response.cookies.set(OAUTH_COOKIE, flow.cookie, {
          httpOnly: true,
          sameSite: 'lax',
          secure: process.env.WEBUI_BASE_URL?.startsWith('https:'),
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
        if (!validProvider(body.provider))
          throw new Error('Choose a supported music service.')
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
          throw new Error('Choose a source and destination playlist.')
        const source = body.source
        await locked(async () => {
          const state = await readState()
          const [sources, destinations] = await Promise.all([
            (await providerFor(source)).listPlaylists(),
            (await providerFor(otherProvider(source))).listPlaylists(),
          ])
          const from = sources.find((p) => p.id === body.sourceId)
          const to = destinations.find(
            (p) => p.id === body.destinationId && p.editable,
          )
          if (!from || !to)
            throw new Error(
              'Choose playlists from your connected accounts. The destination must be editable.',
            )
          // One writer per destination prevents ping-pong and conflicting mirrors.
          if (
            state.pairs.some(
              (p) =>
                (p.source === source && p.destinationId === to.id) ||
                (p.source !== source &&
                  (p.sourceId === to.id || p.destinationId === from.id)),
            )
          )
            throw new Error(
              'This playlist already participates in a conflicting pair. Remove that pair before changing its source.',
            )
          const pair: Pair = {
            id: randomUUID(),
            name: from.name,
            source,
            sourceId: from.id,
            destinationId: to.id,
            sourceName: from.name,
            destinationName: to.name,
            mode: body.mode === 'mirror' ? 'mirror' : 'add',
            interval: 3600,
            enabled: true,
          }
          state.pairs.push(pair)
          await saveState(state)
        })
        return json({ created: true }, 201)
      }
      case 'remove':
      case 'toggle':
        await locked(async () => {
          const state = await readState()
          const pair = state.pairs.find((p) => p.id === id)
          if (!pair) throw new Error('Playlist pair not found.')
          if (body.action === 'toggle') pair.enabled = !pair.enabled
          else {
            state.pairs = state.pairs.filter((p) => p.id !== id)
            state.plans = state.plans.filter((p) => p.pairId !== id)
          }
          await saveState(state)
        })
        return json({ saved: true })
      case 'preview':
        return json(await previewPair(id))
      case 'resolve':
        if (
          typeof body.sourceId !== 'string' ||
          typeof body.targetId !== 'string'
        )
          throw new Error('Choose a recording.')
        return json(await resolveMatch(id, body.sourceId, body.targetId))
      case 'apply':
        await applyPlan(id)
        return json({ applied: true })
      default:
        return json({ error: 'Unknown music sync action.' }, 400)
    }
  } catch (error) {
    return json(
      {
        error:
          error instanceof Error
            ? error.message
            : 'The operation failed. Try again.',
      },
      400,
    )
  }
}
