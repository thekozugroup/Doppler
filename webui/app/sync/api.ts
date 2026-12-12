// Browser-side helpers for the sync screens.
import type { AiPreset, AiStatus } from '@/lib/bridge/ai'
import type { BridgeState, Plan, Provider } from '@/lib/bridge/types'

export interface Snapshot extends BridgeState {
  connections: Record<Provider, boolean>
  youtubeConfigured: boolean
  ai: AiStatus
  presets: AiPreset[]
}
const UNREACHABLE = 'The web UI cannot be reached. Check that it is running, then try again.'

/** A request that never got an answer is reported in words, not as "Failed to fetch". */
async function send(input: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(input, init)
  } catch {
    throw new Error(UNREACHABLE)
  }
}
async function read<T>(response: Response, fallback: string): Promise<T> {
  // The session ended while the page was open: go back to sign-in.
  if (response.status === 401) {
    window.location.assign(
      `/sign-in?next=${encodeURIComponent(window.location.pathname + window.location.search)}`,
    )
    throw new Error('Your session ended. Sign in again.')
  }
  const body = await response.json().catch(() => null)
  if (!response.ok || body === null) throw new Error((body && body.error) || fallback)
  return body as T
}
export async function getJson<T>(query = ''): Promise<T> {
  return read(
    await send(`/api/bridge${query}`, { cache: 'no-store' }),
    'Playlist sync could not be loaded. Try again.',
  )
}
export async function action<T = Record<string, unknown>>(
  name: string,
  data: Record<string, unknown> = {},
): Promise<T> {
  return read(
    await send('/api/bridge', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: name, ...data }),
    }),
    'That did not work. Try again.',
  )
}
export const changeCount = (plan?: Plan) =>
  plan?.state === 'pending' ? plan.additions.length + plan.removals.length : 0
export const problemCount = (plan?: Plan) =>
  plan?.state === 'pending' ? plan.issues?.length || 0 : 0
export const message = (error: unknown, fallback: string) =>
  error instanceof Error ? error.message : fallback
