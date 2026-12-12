// Browser-side helpers for the sync screens.
import { formatRelativeInline } from '@/lib/format'
import type { AiPreset, AiStatus } from '@/lib/bridge/ai'
import type { BridgeState, Plan, Provider } from '@/lib/bridge/types'

export interface Snapshot extends BridgeState {
  connections: Record<Provider, boolean>
  youtubeConfigured: boolean
  ai: AiStatus
  presets: AiPreset[]
}
async function read<T>(response: Response, fallback: string): Promise<T> {
  const body = await response.json().catch(() => null)
  if (!response.ok || body === null)
    throw new Error((body && body.error) || fallback)
  return body as T
}
export async function getJson<T>(query = ''): Promise<T> {
  return read(
    await fetch(`/api/bridge${query}`, { cache: 'no-store' }),
    'Could not load playlist sync. Check that the web UI is running, then reload.',
  )
}
export async function action<T = Record<string, unknown>>(
  name: string,
  data: Record<string, unknown> = {},
): Promise<T> {
  return read(
    await fetch('/api/bridge', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: name, ...data }),
    }),
    'The request failed. Try again.',
  )
}
/** The same wording as the rest of the app: "5 minutes ago", "on Mar 11, 2027". */
export const relative = (value?: string) => formatRelativeInline(value)
export const count = (n: number, one: string, many = `${one}s`) =>
  `${new Intl.NumberFormat().format(n)} ${n === 1 ? one : many}`
export const changeCount = (plan?: Plan) =>
  plan?.state === 'pending' ? plan.additions.length + plan.removals.length : 0
export const problemCount = (plan?: Plan) =>
  plan?.state === 'pending' ? plan.issues?.length || 0 : 0
export const message = (error: unknown, fallback: string) =>
  error instanceof Error ? error.message : fallback
