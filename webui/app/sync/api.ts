// Browser-side helpers for the sync screens.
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
const relativeFormat = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto', style: 'narrow' })
export function relative(value?: string): string {
  if (!value) return 'never'
  const minutes = Math.round((Date.parse(value) - Date.now()) / 60_000)
  if (Math.abs(minutes) < 1) return 'just now'
  if (Math.abs(minutes) < 60) return relativeFormat.format(minutes, 'minute')
  if (Math.abs(minutes) < 60 * 24) return relativeFormat.format(Math.round(minutes / 60), 'hour')
  return relativeFormat.format(Math.round(minutes / 1440), 'day')
}
export const count = (n: number, one: string, many = `${one}s`) =>
  `${new Intl.NumberFormat().format(n)} ${n === 1 ? one : many}`
export const changeCount = (plan?: Plan) =>
  plan?.state === 'pending' ? plan.additions.length + plan.removals.length : 0
export const problemCount = (plan?: Plan) =>
  plan?.state === 'pending' ? plan.issues?.length || 0 : 0
export const message = (error: unknown, fallback: string) =>
  error instanceof Error ? error.message : fallback
