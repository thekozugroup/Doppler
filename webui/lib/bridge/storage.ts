import path from 'node:path'
import fs from 'node:fs/promises'
import { CONFIG_DIR } from '../paths.ts'
import { atomicWriteJson } from '../fsx.ts'
import type { BridgeState, Provider } from './types.ts'

export const BRIDGE_DIR = path.join(CONFIG_DIR, 'bridge')
const STATE_FILE = path.join(BRIDGE_DIR, 'state.json')
const CREDENTIALS_FILE = path.join(BRIDGE_DIR, 'credentials.json')
export interface Credentials {
  apple?: { developerToken: string; userToken: string; storefront: string }
  youtube?: { accessToken: string; refreshToken?: string; expiresAt: number }
}
async function readStrict<T>(file: string, fallback: T): Promise<T> {
  let raw: string
  try {
    raw = await fs.readFile(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return fallback
    throw error
  }
  // Never replace corrupt sync state or credentials with defaults on a write.
  try {
    return JSON.parse(raw) as T
  } catch {
    throw new Error(
      `The saved ${path.basename(file)} is invalid. Restore a valid backup before continuing.`,
    )
  }
}
export async function readState(): Promise<BridgeState> {
  return readStrict(STATE_FILE, { pairs: [], plans: [], events: [] })
}
export async function saveState(state: BridgeState): Promise<void> {
  await fs.mkdir(BRIDGE_DIR, { recursive: true, mode: 0o700 })
  await atomicWriteJson(STATE_FILE, state, 0o600)
}
export async function readCredentials(): Promise<Credentials> {
  return readStrict(CREDENTIALS_FILE, {})
}
export async function saveCredentials(credentials: Credentials): Promise<void> {
  await fs.mkdir(BRIDGE_DIR, { recursive: true, mode: 0o700 })
  await atomicWriteJson(CREDENTIALS_FILE, credentials, 0o600)
}
export async function disconnect(provider: Provider): Promise<void> {
  await locked(async () => {
    const credentials = await readCredentials()
    delete credentials[provider]
    await saveCredentials(credentials)
  })
}
// A single fail-closed lock covers review/apply, OAuth refresh and the worker.
// The existing forgiving file lock is unsuitable for external playlist writes.
export async function locked<T>(fn: () => Promise<T>): Promise<T> {
  await fs.mkdir(BRIDGE_DIR, { recursive: true, mode: 0o700 })
  const lock = path.join(BRIDGE_DIR, '.operation-lock')
  try {
    await fs.mkdir(lock)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST')
      throw new Error(
        'Another sync operation is running. Try again when it finishes.',
      )
    throw error
  }
  try {
    return await fn()
  } finally {
    await fs.rmdir(lock)
  }
}
