import path from 'node:path'
import os from 'node:os'
import fs from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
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
    throw new Error('That sync no longer exists. Reload the page.')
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
//
// The lock is a directory that holds a file naming its owner. A process that
// stops mid-check leaves the directory behind, so a lock is taken over when
// its owner is known to be gone: the recorded process is not running on this
// machine, or the lock is older than any request is allowed to run.
const LOCK_DIR = path.join(BRIDGE_DIR, '.operation-lock')
const LOCK_OWNER = 'owner.json'
/** Routes stop after 300 seconds, so no live owner holds the lock this long. */
export const LOCK_MAX_AGE_MS = 10 * 60_000
interface LockOwner {
  pid: number
  host: string
  at: number
  token: string
}
const startedAt = Date.now() - process.uptime() * 1000
function running(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    // EPERM: the process exists but belongs to another user.
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}
async function lockOwner(directory: string): Promise<LockOwner | null> {
  try {
    const owner = JSON.parse(await fs.readFile(path.join(directory, LOCK_OWNER), 'utf8'))
    return owner && Number.isInteger(owner.pid) && Number.isFinite(owner.at) ? owner : null
  } catch {
    return null
  }
}
/** Whether the lock in `directory` was left behind by a process that is gone. */
async function abandoned(directory: string, owner: LockOwner | null): Promise<boolean> {
  // A lock written before owners were recorded, or one whose owner file is
  // not written yet, has only its age to go by.
  const since = owner ? owner.at : (await fs.stat(directory)).mtimeMs
  if (Date.now() - since > LOCK_MAX_AGE_MS) return true
  if (!owner || owner.host !== os.hostname()) return false
  // After a restart in a container the new process often has the old one's
  // number, so a lock from before this process started is not its own.
  if (owner.pid === process.pid) return owner.at < startedAt
  return !running(owner.pid)
}
/**
 * Take over an abandoned lock. The directory is moved aside first, which
 * only one process can do, and is put back if another process had already
 * replaced it with a lock of its own.
 */
async function reclaim(): Promise<boolean> {
  try {
    const judged = await lockOwner(LOCK_DIR)
    if (!(await abandoned(LOCK_DIR, judged))) return false
    const aside = `${LOCK_DIR}.stale-${process.pid}-${randomUUID()}`
    await fs.rename(LOCK_DIR, aside)
    const moved = await lockOwner(aside)
    if (moved?.token !== judged?.token) {
      await fs.rename(aside, LOCK_DIR).catch(() => undefined)
      return false
    }
    await fs.rm(aside, { recursive: true, force: true })
    return true
  } catch {
    // The lock went away, or changed hands, while it was being looked at.
    return false
  }
}
export async function locked<T>(fn: () => Promise<T>): Promise<T> {
  await fs.mkdir(BRIDGE_DIR, { recursive: true, mode: 0o700 })
  const busy = () => new Error('Another check or change is still running. Try again in a moment.')
  try {
    await fs.mkdir(LOCK_DIR)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    if (!(await reclaim())) throw busy()
    try {
      await fs.mkdir(LOCK_DIR)
    } catch (again) {
      if ((again as NodeJS.ErrnoException).code === 'EEXIST') throw busy()
      throw again
    }
  }
  const token = randomUUID()
  const owner: LockOwner = { pid: process.pid, host: os.hostname(), at: Date.now(), token }
  try {
    await fs.writeFile(path.join(LOCK_DIR, LOCK_OWNER), JSON.stringify(owner), { mode: 0o600 })
    return await fn()
  } finally {
    // A lock held past its maximum age may have been taken over. It is then
    // another process's lock and is left alone.
    const current = await lockOwner(LOCK_DIR)
    if (!current || current.token === token) await fs.rm(LOCK_DIR, { recursive: true, force: true })
  }
}
