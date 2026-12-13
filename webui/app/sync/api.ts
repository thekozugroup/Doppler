// Browser-side helpers for the sync screens.
import { request } from '@/lib/api'
import type { AiPreset, AiStatus } from '@/lib/bridge/ai'
import type { BridgeState, Plan, Provider } from '@/lib/bridge/types'

export interface Snapshot extends BridgeState {
  connections: Record<Provider, boolean>
  youtubeConfigured: boolean
  ai: AiStatus
  presets: AiPreset[]
}

/** `fallback` is said when the read fails without a reason of its own. */
export const readBridge = <T>(
  query = '',
  fallback = 'Playlist sync could not be loaded. Try again.',
) => request<T>(`/api/bridge${query}`, undefined, fallback)

export const action = <T = Record<string, unknown>>(
  name: string,
  data: Record<string, unknown> = {},
) =>
  request<T>('/api/bridge', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: name, ...data }),
  })

export const changeCount = (plan?: Plan) =>
  plan?.state === 'pending' ? plan.additions.length + plan.removals.length : 0
export const problemCount = (plan?: Plan) =>
  plan?.state === 'pending' ? plan.issues?.length || 0 : 0
