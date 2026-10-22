import { randomUUID } from 'node:crypto'
import { chooseMatch, fingerprint, sameTrack } from './matching.ts'
import { providerFor, type MusicProvider } from './providers.ts'
import { locked, readState, saveState } from './storage.ts'
import {
  otherProvider,
  type Pair,
  type Plan,
  type Provider,
  type Track,
} from './types.ts'

export type ProviderFactory = (provider: Provider) => Promise<MusicProvider>
export async function buildPlan(
  pair: Pair,
  source: MusicProvider,
  destination: MusicProvider,
): Promise<Plan> {
  const [sourceTracks, destinationTracks] = await Promise.all([
    source.tracks(pair.sourceId),
    destination.tracks(pair.destinationId),
  ])
  const remaining = [...destinationTracks]
  const additions: Plan['additions'] = []
  let unchanged = 0
  for (const track of sourceTracks) {
    let index = remaining.findIndex((candidate) => sameTrack(track, candidate))
    if (index >= 0) {
      remaining.splice(index, 1)
      unchanged++
      continue
    }
    const match = chooseMatch(track, await destination.search(track))
    index = match.target
      ? remaining.findIndex((candidate) => candidate.id === match.target?.id)
      : -1
    if (index >= 0) {
      remaining.splice(index, 1)
      unchanged++
    } else additions.push(match)
  }
  const removals = pair.mode === 'mirror' ? remaining : []
  return {
    id: randomUUID(),
    pairId: pair.id,
    createdAt: new Date().toISOString(),
    sourceHash: fingerprint(sourceTracks),
    destinationHash: fingerprint(destinationTracks),
    additions,
    removals,
    unmatchedDestination: [...remaining],
    unchanged,
    state: 'pending',
    blocked:
      removals.length && pair.source === 'youtube'
        ? 'Apple Music’s public API cannot remove playlist tracks. Remove the listed tracks in Apple Music, then check again, or change this pair to additions only.'
        : undefined,
  }
}
export async function previewPair(
  id: string,
  factory: ProviderFactory = providerFor,
): Promise<Plan> {
  return locked(async () => {
    const state = await readState()
    const pair = state.pairs.find((p) => p.id === id)
    if (!pair) throw new Error('Playlist pair not found.')
    try {
      const plan = await buildPlan(
        pair,
        await factory(pair.source),
        await factory(otherProvider(pair.source)),
      )
      state.plans = [...state.plans.filter((p) => p.pairId !== id), plan]
      pair.checkedAt = plan.createdAt
      delete pair.error
      await saveState(state)
      return plan
    } catch (error) {
      pair.checkedAt = new Date().toISOString()
      pair.error =
        error instanceof Error ? error.message : 'Could not check playlists.'
      // An old preview must not remain actionable after a failed check.
      state.plans = state.plans.filter((p) => p.pairId !== id)
      await saveState(state)
      throw error
    }
  })
}
export async function resolveMatch(
  planId: string,
  sourceId: string,
  targetId: string,
): Promise<Plan> {
  return locked(async () => {
    const state = await readState()
    const plan = state.plans.find((p) => p.id === planId)
    if (!plan || plan.state !== 'pending')
      throw new Error('Refresh the preview before choosing a recording.')
    const match = plan.additions.find(
      (m) => m.source.id === sourceId && !m.target,
    )
    const target = match?.candidates.find(
      (candidate) => candidate.id === targetId,
    )
    if (!match || !target)
      throw new Error('Choose a recording from the search results.')
    match.target = target
    delete match.reason
    const existing = plan.unmatchedDestination.findIndex(
      (track) => track.id === targetId,
    )
    if (existing >= 0) {
      const [track] = plan.unmatchedDestination.splice(existing, 1)
      const removal = plan.removals.findIndex(
        (item) => item.id === track.id && item.entryId === track.entryId,
      )
      if (removal >= 0) plan.removals.splice(removal, 1)
      plan.additions = plan.additions.filter((item) => item !== match)
      plan.unchanged++
    }
    if (!plan.removals.length) delete plan.blocked
    // Changing a recording invalidates any previously displayed approval token.
    plan.id = randomUUID()
    await saveState(state)
    return plan
  })
}
export async function applyPlan(
  planId: string,
  factory: ProviderFactory = providerFor,
): Promise<void> {
  await locked(async () => {
    const state = await readState()
    const plan = state.plans.find((p) => p.id === planId)
    const pair = state.pairs.find((p) => p.id === plan?.pairId)
    if (!plan || !pair || plan.state !== 'pending')
      throw new Error(
        'This preview is no longer available. Check for changes again.',
      )
    if (Date.now() - Date.parse(plan.createdAt) > 30 * 60_000)
      throw new Error('This preview expired. Check for changes again.')
    if (plan.blocked) throw new Error(plan.blocked)
    if (plan.additions.some((match) => !match.target))
      throw new Error(
        'Choose a recording for every unmatched track before applying.',
      )
    const source = await factory(pair.source)
    const destination = await factory(otherProvider(pair.source))
    const [sourceTracks, destinationTracks] = await Promise.all([
      source.tracks(pair.sourceId),
      destination.tracks(pair.destinationId),
    ])
    if (
      fingerprint(sourceTracks) !== plan.sourceHash ||
      fingerprint(destinationTracks) !== plan.destinationHash
    ) {
      plan.state = 'failed'
      plan.error =
        'A playlist changed since this preview. Check for changes again.'
      await saveState(state)
      throw new Error(plan.error)
    }
    plan.state = 'applying'
    await saveState(state)
    let added = 0
    let removed = 0
    try {
      // Add first. An unavailable recording can never cause a destructive removal.
      for (const match of plan.additions) {
        await destination.add(pair.destinationId, match.target as Track)
        added++
      }
      for (const track of plan.removals) {
        await destination.remove(pair.destinationId, track)
        removed++
      }
      plan.state = 'applied'
      pair.syncedAt = new Date().toISOString()
      delete pair.error
      state.events.unshift({
        id: randomUUID(),
        pairId: pair.id,
        name: pair.name,
        at: pair.syncedAt,
        message: `Added ${added} · Removed ${removed}`,
        status: 'success',
      })
    } catch (error) {
      plan.state = 'failed'
      plan.error = `Stopped after ${added} additions and ${removed} removals. ${error instanceof Error ? error.message : 'Service unavailable.'} Check again to review the remaining changes.`
      pair.error = plan.error
      state.events.unshift({
        id: randomUUID(),
        pairId: pair.id,
        name: pair.name,
        at: new Date().toISOString(),
        message: plan.error,
        status: 'error',
      })
      throw new Error(plan.error)
    } finally {
      state.events = state.events.slice(0, 100)
      await saveState(state)
    }
  })
}
