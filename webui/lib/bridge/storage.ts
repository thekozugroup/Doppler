import path from 'node:path'
import os from 'node:os'
import fs from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { CONFIG_DIR } from '../paths.ts'
import { atomicWriteJson } from '../fsx.ts'
import { Refusal } from './errors.ts'
import { optionsAffectPlan, type PlanOptions } from './options.ts'
import { cleanRules, DEFAULT_RULES, type Rules } from './rules.ts'
import type { BridgeState, Pair, Provider, Track, Verdict } from './types.ts'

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
  /**
   * The recordings a person chose, by source recording id. A search need not
   * return one again, and a playlist can lose it, so it is kept whole. It
   * counts for as long as the link names it. A match the checks made is not
   * here: they may find a better one once its entry is gone.
   */
  picked?: Record<string, Track>
  /** Decision-model verdicts by `<side>:<recording id>`, so each is asked once. */
  verdicts: Record<string, Verdict>
  /** The rules those verdicts were given under. Other rules: the verdicts are dropped. */
  rulesKey?: string
  /**
   * Search results by source id for tracks waiting to be added, and by
   * `issue:<side>:<recording id>` for problem tracks (`issue:<side>:entry:<entry id>`
   * for a dead entry whose recording is not known). `listed`: the
   * recordings as a search on request listed them, already in order.
   * `asked`: someone asked for this search of a track to add.
   */
  searches?: Record<string, { at: string; candidates: Track[]; listed?: true; asked?: true }>
  /**
   * Replacements a person made that a check still has to know about. Where
   * the service cannot remove playlist tracks, the old entry stays in its
   * playlist until the person removes it, and until then it is neither
   * matched nor reported as a problem again. Everywhere, the new recording
   * counts as being in the playlist for a few minutes, even while the
   * service's reading does not list it yet.
   */
  replaced?: Replaced[]
  /**
   * Source recordings a person matched to a playlist entry that is also the
   * counterpart of another source track ("use the one that is there"). Such
   * a track needs no entry of its own, so it is not added again. It stays
   * listed for as long as the entry it is linked to is in the playlist.
   */
  shared?: string[]
  /**
   * What a playlist that reads as empty held before, until it reads otherwise.
   * An empty reading can be wrong, and says nothing about the tracks.
   */
  before?: { source?: Track[]; destination?: Track[] }
}
export interface Replaced {
  side: 'source' | 'destination'
  /** The old entry: its playlist entry where the service names one, else its recording. */
  entryId?: string
  id: string
  /** The recording that took its place: added for it, or already in the playlist. */
  by: string
  /** The same recording by name, to know the track it belongs to before the service lists it. */
  recording?: Track
  /** When the replacement was made. A service's reading can lag behind an add. */
  at?: string
  /** The service removed the old entry itself: nothing waits for the person. */
  removed?: true
}
const isTrack = (item: unknown): item is Track =>
  Boolean(item) &&
  (['id', 'title', 'artist'] as const).every((key) => typeof (item as Track)[key] === 'string')
/**
 * The replacements of a saved memory that can be read. The file is a cache a
 * person or another version may have written, so an item that is not a whole
 * record is left out instead of stopping every check.
 */
export function cleanReplaced(saved: unknown): Replaced[] {
  if (!Array.isArray(saved)) return []
  const text = (value: unknown): value is string => typeof value === 'string' && value !== ''
  return saved.flatMap((item): Replaced[] => {
    if (!item || typeof item !== 'object') return []
    const { side, entryId, id, by, recording, at, removed } = item as Record<string, unknown>
    if ((side !== 'source' && side !== 'destination') || !text(id) || !text(by)) return []
    return [
      {
        side,
        ...(text(entryId) ? { entryId } : {}),
        id,
        by,
        ...(isTrack(recording) ? { recording } : {}),
        ...(text(at) && Number.isFinite(Date.parse(at)) ? { at } : {}),
        ...(removed === true ? { removed } : {}),
      },
    ]
  })
}
export function setBefore(memory: Memory, before: NonNullable<Memory['before']>): void {
  const { source, destination } = before
  if (source?.length || destination?.length)
    memory.before = {
      ...(source?.length ? { source } : {}),
      ...(destination?.length ? { destination } : {}),
    }
  else delete memory.before
}
/** The parts of a saved memory that can be read. Anything else is left out. */
function cleanMemory(saved: unknown): Memory {
  const record = <T>(value: unknown, fits: (item: T) => boolean): Record<string, T> =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value as Record<string, T>).filter(([, it]) => fits(it)))
      : {}
  const tracks = (value: unknown) => (Array.isArray(value) ? value.filter(isTrack) : [])
  const read = record<unknown>(saved, () => true) as Partial<Memory>
  const memory: Memory = {
    ...read,
    source: tracks(read.source),
    destination: tracks(read.destination),
    links: record<string>(read.links, (id) => typeof id === 'string'),
    verdicts: record<Verdict>(read.verdicts, (item) => Array.isArray(item?.issues)),
    searches: record<NonNullable<Memory['searches']>[string]>(
      read.searches,
      (item) => Array.isArray(item?.candidates) && item.candidates.every(isTrack),
    ),
  }
  setPicked(memory, record<Track>(read.picked, isTrack))
  setBefore(memory, {
    source: tracks(read.before?.source),
    destination: tracks(read.before?.destination),
  })
  const replaced = cleanReplaced(read.replaced)
  if (replaced.length) memory.replaced = replaced
  else delete memory.replaced
  return memory
}
/** Keep the chosen recordings the links still name. */
export function setPicked(memory: Memory, picked: Record<string, Track>): void {
  const kept = Object.entries(picked).filter(([id, track]) => memory.links[id] === track.id)
  if (kept.length) memory.picked = Object.fromEntries(kept)
  else delete memory.picked
}
const memoryFile = (pairId: string) => {
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(pairId))
    throw new Error('That sync no longer exists. Reload the page.')
  return path.join(BRIDGE_DIR, 'pairs', `${pairId}.json`)
}
export async function readMemory(pairId: string): Promise<Memory> {
  try {
    // Memory is a cache: losing it costs one round of searches, so a corrupt
    // file is dropped rather than treated as an outage.
    return cleanMemory(JSON.parse(await fs.readFile(memoryFile(pairId), 'utf8')))
  } catch {
    return { source: [], destination: [], links: {}, verdicts: {} }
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
/**
 * Save the library rules. Changes that wait were proposed under the old
 * rules, so they are discarded, and every pair that was checked is marked
 * until its next check: "in sync" is no longer known to be true. Saving the
 * rules as they are changes nothing. Call it inside `locked`.
 */
export async function saveRules(input: unknown): Promise<Rules> {
  const rules = cleanRules(input)
  if (isDeepStrictEqual(rules, await readRules())) return rules
  await fs.mkdir(BRIDGE_DIR, { recursive: true, mode: 0o700 })
  await atomicWriteJson(RULES_FILE, rules, 0o600)
  const state = await readState()
  const checked = state.pairs.filter((pair) => pair.checkedAt)
  if (checked.length || state.plans.some((plan) => plan.state === 'pending')) {
    for (const pair of checked) pair.stale = 'rules'
    state.plans = state.plans.filter((plan) => plan.state !== 'pending')
    await saveState(state)
  }
  return rules
}
/**
 * Make `change` to the options of `pair`. When it alters what a check
 * proposes (the mode, what is applied automatically, the rules check, the
 * remembered decisions), the last check no longer holds: its plan is
 * discarded and the pair is marked until its next check. A change to anything
 * else, such as the name or the download, leaves both alone. The caller
 * saves `state`. True when the pair's plan was discarded.
 */
export function changeOptions(state: BridgeState, pair: Pair, change: () => void): boolean {
  const before: PlanOptions = {
    mode: pair.mode,
    auto: pair.auto,
    eraCheck: pair.eraCheck,
    skipped: pair.skipped && [...pair.skipped],
    accepted: pair.accepted && [...pair.accepted],
  }
  change()
  if (!optionsAffectPlan(before, pair)) return false
  state.plans = state.plans.filter((plan) => plan.pairId !== pair.id)
  if (pair.checkedAt) pair.stale ??= 'options'
  return true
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
// Writes to the count are queued within this process. The web UI and the
// watcher are two processes, and each reads the file, adds and writes it
// back: two that spend at the same moment can lose one of the two amounts.
// That is accepted. The count is an estimate, and the allowance Google keeps
// is the one that decides.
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
// The lock is a directory that holds a file naming its owner. While the owner
// runs it writes the time into that file once a minute. A process that stops
// mid-check leaves the directory behind, so a lock is taken over when its
// owner is known to be gone: the recorded process is not running on this
// machine, its number now belongs to a process that started at another time,
// or the time in the file has not been refreshed for ten minutes.
const LOCK_DIR = path.join(BRIDGE_DIR, '.operation-lock')
const LOCK_OWNER = 'owner.json'
/** A lock whose owner has not refreshed it for this long is taken over. */
export const LOCK_MAX_AGE_MS = 10 * 60_000
const LOCK_REFRESH_MS = 60_000
// Only one caller at a time may judge and remove an abandoned lock. This
// directory marks that caller. Removing takes a few file operations, so a
// marker this old was left by a process that stopped in the middle.
const RECLAIM_DIR = `${LOCK_DIR}.reclaim`
const RECLAIM_MAX_AGE_MS = 60_000
/**
 * The clock and the repeating timer of the lock. Tests replace them, because
 * a test cannot wait ten minutes for a lock to age.
 */
export const lockTiming = {
  now: (): number => Date.now(),
  /** Call `beat` every `ms` until the returned function is called. */
  every(beat: () => Promise<void>, ms: number): () => void {
    const timer = setInterval(() => void beat(), ms)
    // The timer alone must not keep the process running.
    timer.unref()
    return () => clearInterval(timer)
  },
}
interface LockOwner {
  pid: number
  host: string
  at: number
  token: string
  /** When the owner's process started, as the system counts it. Absent where that cannot be read. */
  started?: string
  /** The sync whose check this is, when it is one. */
  checking?: string
}
const startedAt = Date.now() - process.uptime() * 1000
/**
 * When process `pid` started: field 22 of /proc/<pid>/stat, in clock ticks
 * since the machine started. Two processes that were given the same number
 * one after the other differ in it. Undefined where there is no /proc (macOS,
 * Windows) or the process cannot be read.
 */
export async function processStart(pid: number): Promise<string | undefined> {
  try {
    const stat = await fs.readFile(`/proc/${pid}/stat`, 'utf8')
    // The second field is the program's name in brackets and may itself hold
    // spaces and brackets, so the fields are counted from the last ")".
    const field = stat
      .slice(stat.lastIndexOf(')') + 1)
      .trim()
      .split(/\s+/)[19]
    return field && /^\d+$/.test(field) ? field : undefined
  } catch {
    return undefined
  }
}
const ownStart = processStart(process.pid)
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
  // A running owner refreshes the time every minute, so an old time means
  // the owner stopped, even where its process cannot be looked up.
  if (lockTiming.now() - since > LOCK_MAX_AGE_MS) return true
  if (!owner || owner.host !== os.hostname()) return false
  // After a restart in a container the new process often has the old one's
  // number, so a lock from before this process started is not its own.
  if (owner.pid === process.pid) {
    if (owner.at < startedAt) return true
    return Boolean(owner.started) && ((await ownStart) ?? owner.started) !== owner.started
  }
  if (!running(owner.pid)) return true
  // The number is in use, but by a process that started at another time:
  // the owner is gone and its number was given out again. Where either
  // start time is unknown, the running process is taken to be the owner.
  const started = owner.started ? await processStart(owner.pid) : undefined
  return started !== undefined && started !== owner.started
}
/**
 * Take over an abandoned lock. One caller at a time does this, so two
 * callers cannot both judge the same old lock and the slower one then remove
 * the new lock the faster one has just taken.
 */
async function reclaim(): Promise<boolean> {
  try {
    await fs.mkdir(RECLAIM_DIR)
  } catch {
    const marker = await fs.stat(RECLAIM_DIR).catch(() => null)
    if (!marker || Date.now() - marker.mtimeMs <= RECLAIM_MAX_AGE_MS) return false
    // The marker was left by a takeover that stopped midway. It is taken
    // away and the takeover tried once more now, so this caller is not
    // turned away for a lock nobody holds. Moving it aside is something only
    // one of several callers can do; the others are refused. What was moved
    // is looked at again, in case it was a new marker made in the meantime.
    const old = `${RECLAIM_DIR}.old-${process.pid}-${randomUUID()}`
    try {
      await fs.rename(RECLAIM_DIR, old)
    } catch {
      return false
    }
    const moved = await fs.stat(old).catch(() => null)
    if (moved && Date.now() - moved.mtimeMs <= RECLAIM_MAX_AGE_MS) {
      await fs.rename(old, RECLAIM_DIR).catch(() => fs.rmdir(old).catch(() => undefined))
      return false
    }
    await fs.rmdir(old).catch(() => undefined)
    try {
      await fs.mkdir(RECLAIM_DIR)
    } catch {
      return false
    }
  }
  try {
    const judged = await lockOwner(LOCK_DIR)
    if (!(await abandoned(LOCK_DIR, judged))) return false
    // The directory is moved aside, which only one process can do, and what
    // was moved is read again. The owner may have finished and another
    // caller taken a new lock since the first reading; that lock is put back.
    const aside = `${LOCK_DIR}.stale-${process.pid}-${randomUUID()}`
    await fs.rename(LOCK_DIR, aside)
    const moved = await lockOwner(aside)
    if (moved?.token !== judged?.token || !(await abandoned(aside, moved))) {
      await fs.rename(aside, LOCK_DIR).catch(() => undefined)
      return false
    }
    await fs.rm(aside, { recursive: true, force: true })
    return true
  } catch {
    // The lock went away, or changed hands, while it was being looked at.
    return false
  } finally {
    await fs.rmdir(RECLAIM_DIR).catch(() => undefined)
  }
}
/** The sync being checked now, by the web UI, an agent or the hourly watcher. */
export async function runningCheck(): Promise<string | undefined> {
  const owner = await lockOwner(LOCK_DIR)
  return owner?.checking && !(await abandoned(LOCK_DIR, owner)) ? owner.checking : undefined
}
/** The refusal a running check gives to everything else, or undefined when none runs. */
export async function checkInTheWay(): Promise<string | undefined> {
  const id = await runningCheck()
  const name =
    id && (await readState().catch(() => null))?.pairs.find((pair) => pair.id === id)?.name
  return name ? `“${name}” is being checked. Try again when the check is finished.` : undefined
}
/** Runs `fn` alone. `checking` names the sync when `fn` is a check, for `runningCheck`. */
export async function locked<T>(fn: () => Promise<T>, checking?: string): Promise<T> {
  await fs.mkdir(BRIDGE_DIR, { recursive: true, mode: 0o700 })
  // Refused before anything ran, so nothing was written.
  const busy = async () =>
    new Refusal(
      (await checkInTheWay()) ?? 'Another check or change is still running. Try again in a moment.',
    )
  try {
    await fs.mkdir(LOCK_DIR)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    if (!(await reclaim())) throw await busy()
    try {
      await fs.mkdir(LOCK_DIR)
    } catch (again) {
      if ((again as NodeJS.ErrnoException).code === 'EEXIST') throw await busy()
      throw again
    }
  }
  const token = randomUUID()
  const file = path.join(LOCK_DIR, LOCK_OWNER)
  const started = await ownStart
  const record = (): LockOwner => ({
    pid: process.pid,
    host: os.hostname(),
    at: lockTiming.now(),
    token,
    started,
    checking,
  })
  try {
    await fs.writeFile(file, JSON.stringify(record()), { mode: 0o600 })
  } catch (error) {
    // The directory just made has no owner file. Removing it this way cannot
    // remove another caller's lock, because a directory with a file in it is
    // not removed.
    await fs.rmdir(LOCK_DIR).catch(() => undefined)
    throw error
  }
  // The time is written to a second file and moved into place, so a reader
  // never finds half a file. It is only written while the lock is still this
  // caller's: a lock taken over after ten silent minutes is another's.
  const refresh = async () => {
    try {
      if ((await lockOwner(LOCK_DIR))?.token !== token) return
      const next = `${file}.${token}`
      await fs.writeFile(next, JSON.stringify(record()), { mode: 0o600 })
      await fs.rename(next, file)
    } catch {
      // A refresh that fails is tried again a minute later.
    }
  }
  let refreshing: Promise<void> = Promise.resolve()
  const stop = lockTiming.every(() => (refreshing = refresh()), LOCK_REFRESH_MS)
  try {
    return await fn()
  } finally {
    stop()
    // A refresh still being written would otherwise land in the next
    // caller's lock.
    await refreshing
    // The directory is removed only when its file still names this caller.
    // A missing file or another token means the lock was taken over, or put
    // in place by someone else, and it is left for its owner or for its age.
    if ((await lockOwner(LOCK_DIR))?.token === token)
      await fs.rm(LOCK_DIR, { recursive: true, force: true })
  }
}
