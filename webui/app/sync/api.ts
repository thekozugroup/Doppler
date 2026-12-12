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

export const readBridge = <T>(query = '') =>
  request<T>(`/api/bridge${query}`, undefined, 'Playlist sync could not be loaded. Try again.')

export const action = <T = Record<string, unknown>>(
  name: string,
  data: Record<string, unknown> = {},
) =>
  request<T>(
    '/api/bridge',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: name, ...data }),
    },
    'That did not work. Try again.',
  )

export const changeCount = (plan?: Plan) =>
  plan?.state === 'pending' ? plan.additions.length + plan.removals.length : 0
export const problemCount = (plan?: Plan) =>
  plan?.state === 'pending' ? plan.issues?.length || 0 : 0
