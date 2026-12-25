import path from 'node:path'
import { atomicWriteText } from '../fsx.ts'
import { CONFIG_DIR } from '../paths.ts'
import { planIsFresh } from './types.ts'
import { readState } from './storage.ts'
import { runScheduled } from './engine.ts'

// Report a responsive worker even during a long sync. No HTTP listener or
// service credentials are needed by the Compose health check.
const heartbeat = path.join(CONFIG_DIR, '.playlist-sync-heartbeat')
let writing = false
async function beat() {
  if (writing) return
  writing = true
  try {
    await atomicWriteText(heartbeat, String(Date.now()), 0o600)
  } catch {
    console.error('Cannot write the playlist sync heartbeat. Check config folder permissions.')
  } finally {
    writing = false
  }
}

let stopping = false
process.on('SIGTERM', () => {
  stopping = true
})
process.on('SIGINT', () => {
  stopping = true
})
await beat()
const timer = setInterval(() => void beat(), 30_000)
timer.unref()
console.log(
  'Playlist sync watcher started. Synced playlists set to automatic apply verified changes. Everything else waits for you.',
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
        planIsFresh(plan)
      )
        continue
      if (
        pair.enabled &&
        (!pair.checkedAt || Date.now() - Date.parse(pair.checkedAt) >= pair.interval * 1000)
      ) {
        try {
          await runScheduled(pair.id)
        } catch {
          console.error('Playlist check failed. Check Activity in Doppler.')
        }
      }
    }
  } catch {
    console.error('Watcher could not read sync state. Check the config folder.')
  }
  for (let second = 0; second < 30 && !stopping; second++)
    await new Promise((resolve) => setTimeout(resolve, 1000))
}
clearInterval(timer)
