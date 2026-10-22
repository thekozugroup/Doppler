import { readState } from './storage.ts'
import { previewPair } from './engine.ts'

let stopping = false
process.on('SIGTERM', () => {
  stopping = true
})
process.on('SIGINT', () => {
  stopping = true
})
console.log(
  'Playlist sync watcher started. Changes require review; no remote writes are automatic.',
)
while (!stopping) {
  try {
    const state = await readState()
    for (const pair of state.pairs) {
      if (stopping) break
      const plan = state.plans.find((item) => item.pairId === pair.id)
      // Preserve an unreviewed change set rather than replacing its approval token.
      if (
        plan?.state === 'pending' &&
        (plan.additions.length || plan.removals.length)
      )
        continue
      if (
        pair.enabled &&
        (!pair.checkedAt ||
          Date.now() - Date.parse(pair.checkedAt) >= pair.interval * 1000)
      ) {
        try {
          await previewPair(pair.id)
        } catch (error) {
          console.error(
            error instanceof Error ? error.message : 'Playlist check failed.',
          )
        }
      }
    }
  } catch (error) {
    console.error(
      error instanceof Error
        ? error.message
        : 'Watcher could not read sync state.',
    )
  }
  for (let second = 0; second < 30 && !stopping; second++)
    await new Promise((resolve) => setTimeout(resolve, 1000))
}
