// Browser-side helpers for the sync screens.
import { request } from '@/lib/api'
import type { AiPreset, AiStatus } from '@/lib/bridge/ai'
import type { Rules } from '@/lib/bridge/rules'
import type { BridgeState, Plan, Provider } from '@/lib/bridge/types'

export interface Snapshot extends BridgeState {
  /** The sync being checked now, wherever that check was started. */
  checking?: string
  connections: Record<Provider, boolean>
  youtubeConfigured: boolean
  ai: AiStatus
  presets: AiPreset[]
  rules: Rules
  /** An estimate of today's YouTube Data API use, counted by this app. */
  youtubeQuota: { day: string; used: number; limit: number }
}

/** `fallback` is said when the read fails without a reason of its own; without one, the general sentence for the status is. */
export const readBridge = <T>(query = '', fallback?: string) =>
  request<T>(`/api/bridge${query}`, undefined, fallback)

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
