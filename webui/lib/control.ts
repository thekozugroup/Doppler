// The UI side of the control-file protocol in downloader/gamdl_sync/control.py.
// Dropping a file in /config/control is the whole API: the daemon polls the
// directory every second, so no docker socket and no restart is ever needed.
import path from 'path'
import { promises as fsp } from 'fs'
import { CONFIG_DIR, CONTROL_DIR } from './paths.ts'
import { atomicWriteJson, withFileLock } from './fsx.ts'

const SYNC_NOW = 'sync-now'
const RELOAD = 'reload'

async function emit(name: string, payload: Record<string, unknown> = {}): Promise<void> {
  await atomicWriteJson(path.join(CONTROL_DIR, name), payload)
}

/** What the request the daemon has not read yet asks for. Read as the daemon reads it: a file without a list is for all. */
async function waitingUrls(): Promise<string[] | 'all'> {
  let raw: string
  try {
    raw = await fsp.readFile(path.join(CONTROL_DIR, SYNC_NOW), 'utf-8')
  } catch {
    return []
  }
  try {
    const { urls } = JSON.parse(raw) as { urls?: unknown }
    const listed = Array.isArray(urls) ? urls.filter((u) => typeof u === 'string' && u.trim()) : []
    return listed.length ? listed : 'all'
  } catch {
    return 'all'
  }
}

export async function requestSync(urls?: string[]): Promise<void> {
  const scoped = (urls || []).filter((u) => typeof u === 'string' && u.trim())
  // The lock is beside the folder, as the daemon clears what it does not know from inside it.
  await withFileLock(path.join(CONFIG_DIR, SYNC_NOW), async () => {
    const waiting = await waitingUrls()
    // A request that has not been picked up yet is added to, not replaced. One
    // for every playlist, old or new, covers the rest.
    const all = !scoped.length || waiting === 'all'
    await emit(SYNC_NOW, all ? {} : { urls: [...new Set([...waiting, ...scoped])] })
  })
}

export async function requestReload(): Promise<void> {
  await emit(RELOAD)
}
