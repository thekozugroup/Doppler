import { readState } from './storage.ts'
import { runScheduled } from './engine.ts'

let stopping = false
process.on('SIGTERM', () => {
  stopping = true
})
process.on('SIGINT', () => {
  stopping = true
})
console.log(
  'Playlist sync watcher started. Pairs set to automatic apply verified changes; everything else waits for review.',
)
while (!stopping) {
  try {
    const state = await readState()
    for (const pair of state.pairs) {
      if (stopping) break
      const plan = state.plans.find((item) => item.pairId === pair.id)
      // Preserve an unreviewed change set rather than replacing its approval
      // token. An automatic pair is checked on schedule regardless: decisions
      // made in review are remembered, and new tracks must keep flowing.
      if (
        !pair.auto &&
        plan?.state === 'pending' &&
        (plan.additions.length || plan.removals.length) &&
        Date.now() - Date.parse(plan.createdAt) < 30 * 60_000
      )
        continue
      if (
        pair.enabled &&
        (!pair.checkedAt ||
          Date.now() - Date.parse(pair.checkedAt) >= pair.interval * 1000)
      ) {
        try {
          await runScheduled(pair.id)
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
