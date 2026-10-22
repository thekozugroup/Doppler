export type Provider = 'apple' | 'youtube'
export interface Track {
  id: string
  title: string
  artist: string
  isrc?: string
  duration?: number
  entryId?: string
}
export interface Playlist {
  id: string
  name: string
  count?: number
  editable: boolean
}
export interface Pair {
  id: string
  name: string
  source: Provider
  sourceId: string
  destinationId: string
  sourceName: string
  destinationName: string
  mode: 'add' | 'mirror'
  interval: number
  enabled: boolean
  checkedAt?: string
  syncedAt?: string
  error?: string
}
export interface Match {
  source: Track
  target?: Track
  candidates: Track[]
  reason?: string
}
export interface Plan {
  id: string
  pairId: string
  createdAt: string
  sourceHash: string
  destinationHash: string
  additions: Match[]
  removals: Track[]
  unmatchedDestination: Track[]
  unchanged: number
  blocked?: string
  state: 'pending' | 'applying' | 'applied' | 'failed'
  error?: string
}
export interface Event {
  id: string
  pairId: string
  name: string
  at: string
  message: string
  status: 'success' | 'error'
}
export interface BridgeState {
  pairs: Pair[]
  plans: Plan[]
  events: Event[]
}
export const providerName = (provider: Provider) =>
  provider === 'apple' ? 'Apple Music' : 'YouTube Music'
export const otherProvider = (provider: Provider): Provider =>
  provider === 'apple' ? 'youtube' : 'apple'
