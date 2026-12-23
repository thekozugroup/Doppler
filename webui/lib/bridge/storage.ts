import path from 'node:path'
import fs from 'node:fs/promises'
import { CONFIG_DIR } from '../paths.ts'
import { atomicWriteJson } from '../fsx.ts'
import { cleanRules, DEFAULT_RULES, type Rules } from './rules.ts'
import type { BridgeState, Provider, Track, Verdict } from './types.ts'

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
/**
 * What a pair looked like at its last check. It is what lets a later check
 * name a track the service has since withdrawn, skip searches it has already
 * done, and show a comparison without calling either service.
 */
export interface Memory {
  checkedAt?: string
  source: Track[]
  destination: Track[]
  /** Source recording id → the destination recording it was matched to. */
  links: Record<string, string>
  /** Decision-model verdicts by `<side>:<recording id>`, so each is asked once. */
  verdicts: Record<string, Verdict>
  /** The rules those verdicts were given under. Other rules: the verdicts are dropped. */
  rulesKey?: string
  /** Search results by source id for tracks waiting to be added, and by
   *  `issue:<side>:<recording id>` for flagged entries. */
  searches?: Record<string, { at: string; candidates: Track[] }>
}
const memoryFile = (pairId: string) => {
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(pairId))
    throw new Error('That pair no longer exists. Reload the page.')
  return path.join(BRIDGE_DIR, 'pairs', `${pairId}.json`)
}
export async function readMemory(pairId: string): Promise<Memory> {
  const empty: Memory = { source: [], destination: [], links: {}, verdicts: {} }
  try {
    // Memory is a cache: losing it costs one round of searches, so a corrupt
    // file is dropped rather than treated as an outage.
    const saved = JSON.parse(await fs.readFile(memoryFile(pairId), 'utf8'))
    return { ...empty, ...(saved && typeof saved === 'object' ? saved : {}) }
  } catch {
    return empty
  }
}
export async function saveMemory(pairId: string, memory: Memory): Promise<void> {
  await fs.mkdir(path.join(BRIDGE_DIR, 'pairs'), { recursive: true, mode: 0o700 })
  await atomicWriteJson(memoryFile(pairId), memory, 0o600)
}
export async function removeMemory(pairId: string): Promise<void> {
  await fs.rm(memoryFile(pairId), { force: true })
}
const RULES_FILE = path.join(BRIDGE_DIR, 'rules.json')
/** The library rules. A missing or unreadable file means the defaults. */
export async function readRules(): Promise<Rules> {
  try {
    return cleanRules(JSON.parse(await fs.readFile(RULES_FILE, 'utf8')))
  } catch {
    return DEFAULT_RULES
  }
}
export async function saveRules(input: unknown): Promise<Rules> {
  const rules = cleanRules(input)
  await fs.mkdir(BRIDGE_DIR, { recursive: true, mode: 0o700 })
  await atomicWriteJson(RULES_FILE, rules, 0o600)
  return rules
}

// --- YouTube request budget ------------------------------------------------
// Google gives each project a daily allowance (10,000 units unless raised) and
// one search costs 100 of them. The count kept here is an estimate: it only
// knows the requests this app made.
const QUOTA_FILE = path.join(BRIDGE_DIR, 'quota.json')
export interface Quota {
  /** The Pacific-time day the count belongs to; Google resets at its midnight. */
  day: string
  used: number
  limit: number
}
const quotaDay = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' }).format(new Date())
export const quotaLimit = () => {
  const set = Number(process.env.YOUTUBE_DAILY_QUOTA)
  return Number.isFinite(set) && set >= 100 ? Math.floor(set) : 10_000
}
export async function readQuota(): Promise<Quota> {
  const day = quotaDay()
  const limit = quotaLimit()
  try {
    const saved = JSON.parse(await fs.readFile(QUOTA_FILE, 'utf8')) as Partial<Quota>
    if (saved.day === day && Number.isFinite(saved.used))
      return { day, used: Math.max(0, Number(saved.used)), limit }
  } catch {
    // No count yet today.
  }
  return { day, used: 0, limit }
}
let quotaWrites: Promise<unknown> = Promise.resolve()
/** Count `units` against today. `full` marks the allowance as spent, when Google says so. */
export function spendQuota(units: number, full = false): Promise<void> {
  const next = quotaWrites.then(async () => {
    const quota = await readQuota()
    quota.used = full ? Math.max(quota.limit, quota.used) : quota.used + units
    await fs.mkdir(BRIDGE_DIR, { recursive: true, mode: 0o700 })
    await atomicWriteJson(QUOTA_FILE, { day: quota.day, used: quota.used }, 0o600)
  })
  // The count is a convenience: failing to save it must not fail a request.
  quotaWrites = next.catch(() => undefined)
  return quotaWrites as Promise<void>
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
      throw new Error('Another check or change is still running. Try again in a moment.')
    throw error
  }
  try {
    return await fn()
  } finally {
    await fs.rmdir(lock)
  }
}
