// Shared-file primitives, matching downloader/gamdl_sync/state.py: every write
// is temp-file + fsync + rename so a reader never observes a torn file, and
// read-modify-write cycles are serialised through a sidecar lockfile.
//
// Locking: both sides race for the SAME `<path>.lock` file using O_EXCL, which
// is the one primitive Node and Python both have — Node has no flock binding and
// a native dependency is off the table. An earlier version had the daemon take
// an flock on `<path>.lock` while this side took an O_EXCL lock on
// `<path>.webui.lock`; two mechanisms on two filenames are two locks that never
// exclude each other, which is worse than no lock because the code reads as
// though it is safe. LOCK_STALE_MS must stay equal to LOCK_STALE_SECONDS in
// downloader/gamdl_sync/state.py, or the two sides will disagree about when a
// lock left behind by a crashed process may be broken.
import fs from 'fs'
import fsp from 'fs/promises'
import path from 'path'
import crypto from 'crypto'

const LOCK_SUFFIX = '.lock'
const LOCK_TIMEOUT_MS = 30_000
const LOCK_STALE_MS = 30_000
const LOCK_RETRY_MS = 50

async function acquireLock(target: string): Promise<string> {
  const lockPath = target + LOCK_SUFFIX
  await fsp.mkdir(path.dirname(lockPath), { recursive: true })
  const deadline = Date.now() + LOCK_TIMEOUT_MS
  for (;;) {
    try {
      const handle = await fsp.open(lockPath, 'wx', 0o600)
      try {
        await handle.writeFile(`${process.pid} ${new Date().toISOString()}\n`)
      } finally {
        await handle.close()
      }
      return lockPath
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code !== 'EEXIST') throw error
      const stat = await fsp.stat(lockPath).catch(() => null)
      if (stat && Date.now() - stat.mtimeMs > LOCK_STALE_MS) {
        // The holder died without releasing; break the lock and retry.
        await fsp.unlink(lockPath).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== 'ENOENT') throw error
        })
        continue
      }
      if (Date.now() >= deadline) {
        throw new Error('Another process is saving this file. Try again in a moment.')
      }
      await new Promise((resolve) => setTimeout(resolve, LOCK_RETRY_MS))
    }
  }
}

export async function withFileLock<T>(target: string, fn: () => Promise<T>): Promise<T> {
  const lockPath = await acquireLock(target)
  try {
    return await fn()
  } finally {
    if (lockPath) await fsp.unlink(lockPath).catch(() => {})
  }
}

/** Only errors with explicit recovery guidance may be sent to the browser. */
class ConfigReadError extends Error {}

export function configMessage(error: unknown, fallback: string): string {
  return error instanceof ConfigReadError ? error.message : fallback
}

/** Only an absent file can mean first use. A read failure must never let
 * the next save replace an owner's configuration with defaults. */
export async function readConfigText(file: string): Promise<string | undefined> {
  const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = fs.constants
  const regular = `Use a regular file for ${path.basename(file)}. Check for links or directories.`
  let handle
  try {
    handle = await fsp.open(file, O_RDONLY | O_NOFOLLOW | O_NONBLOCK)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    if ((error as NodeJS.ErrnoException).code === 'ELOOP') throw new ConfigReadError(regular)
    throw error
  }
  try {
    if (!(await handle.stat()).isFile()) throw new ConfigReadError(regular)
    const data = await handle.readFile()
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(data)
    } catch {
      throw new ConfigReadError(
        `Check the UTF-8 encoding of ${path.basename(file)} or restore a valid backup.`,
      )
    }
  } finally {
    await handle.close()
  }
}

export async function readConfigObject<T extends object>(file: string, fallback: T): Promise<T> {
  const raw = await readConfigText(file)
  if (raw === undefined) return fallback
  try {
    const data: unknown = JSON.parse(raw)
    if (data && typeof data === 'object' && !Array.isArray(data)) return data as T
  } catch {
    // JSON.parse errors can contain a fragment of a private key or token.
  }
  throw new ConfigReadError(
    `The saved ${path.basename(file)} is invalid. Restore a valid backup before continuing.`,
  )
}

export async function readJson<T>(filePath: string, fallback: T): Promise<T> {
  let raw: string
  try {
    raw = await fsp.readFile(filePath, 'utf-8')
  } catch {
    return fallback
  }
  try {
    return JSON.parse(raw) as T
  } catch {
    // A corrupt shared file is an annoyance, not an outage.
    return fallback
  }
}

export async function atomicWriteText(
  filePath: string,
  text: string,
  mode?: number,
): Promise<void> {
  const dir = path.dirname(filePath)
  await fsp.mkdir(dir, { recursive: true })
  const tmp = path.join(
    dir,
    `.${path.basename(filePath)}.${crypto.randomBytes(6).toString('hex')}.tmp`,
  )
  // Private from creation, including when the host's umask is permissive.
  const handle = await fsp.open(tmp, 'wx', 0o600)
  try {
    try {
      await handle.writeFile(text, 'utf-8')
      if (mode !== undefined) await handle.chmod(mode)
      await handle.sync()
    } finally {
      await handle.close()
    }
    await fsp.rename(tmp, filePath)
    await fsyncDir(dir)
  } catch (error) {
    await fsp.unlink(tmp).catch(() => {})
    throw error
  }
}

export async function atomicWriteJson(
  filePath: string,
  data: unknown,
  mode?: number,
): Promise<void> {
  await atomicWriteText(filePath, JSON.stringify(data, null, 2) + '\n', mode)
}

async function fsyncDir(dir: string): Promise<void> {
  // Persist the rename itself; best-effort because some filesystems refuse
  // directory fds.
  let fd: number | null = null
  try {
    fd = fs.openSync(dir, 'r')
    fs.fsyncSync(fd)
  } catch {
    // ignored
  } finally {
    if (fd !== null) fs.closeSync(fd)
  }
}

// How many bytes we are willing to pull in per requested line before giving up
// on finding earlier line breaks. Log lines are ~200 bytes; 512 is generous.
const TAIL_BYTES_PER_LINE = 512
const TAIL_MAX_BYTES = 4 * 1024 * 1024

// Refuse redirected logs and special files, including pipes that could hold a
// request open. Check the opened descriptor so a path swap cannot change it.
export async function openLogFile(filePath: string): Promise<fsp.FileHandle | null> {
  let handle: fsp.FileHandle | undefined
  try {
    if (!(await fsp.lstat(path.dirname(filePath))).isDirectory()) return null
    const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = fs.constants
    handle = await fsp.open(filePath, O_RDONLY | O_NOFOLLOW | O_NONBLOCK)
    const stat = await handle.stat()
    if (stat.isFile() && stat.nlink === 1) return handle
  } catch {
    // An absent log is normal on the first run and during rotation.
  }
  await handle?.close()
  return null
}

export async function readTextTail(filePath: string, lines: number): Promise<string | null> {
  const handle = await openLogFile(filePath)
  if (!handle) return null
  try {
    const { size } = await handle.stat()
    const want = Math.min(size, Math.min(TAIL_MAX_BYTES, Math.max(1, lines) * TAIL_BYTES_PER_LINE))
    const buffer = Buffer.alloc(want)
    const { bytesRead } = await handle.read(buffer, 0, want, size - want)
    let text = buffer.toString('utf-8', 0, bytesRead)
    if (want < size) {
      // We started mid-line; drop the partial first line.
      const firstBreak = text.indexOf('\n')
      text = firstBreak >= 0 ? text.slice(firstBreak + 1) : ''
    }
    const all = text.split('\n')
    if (all.length && all[all.length - 1] === '') all.pop()
    return all.slice(-lines).join('\n')
  } finally {
    await handle.close()
  }
}

/**
 * The last `lines` whole lines of a file, and the byte offset just after
 * them. A line still being written (no newline yet) is left out and lies
 * after `end`, so a reader that continues from `end` gets it once it is
 * whole. One read of one handle, so the text and the offset always agree.
 * Null when the file cannot be opened.
 */
export async function readWholeTail(
  filePath: string,
  lines: number,
): Promise<{ text: string; end: number } | null> {
  const handle = await openLogFile(filePath)
  if (!handle) return null
  try {
    const { size } = await handle.stat()
    const want = Math.min(size, Math.min(TAIL_MAX_BYTES, Math.max(1, lines) * TAIL_BYTES_PER_LINE))
    const start = size - want
    const buffer = Buffer.alloc(want)
    const { bytesRead } = await handle.read(buffer, 0, want, start)
    const lastBreak = buffer.subarray(0, bytesRead).lastIndexOf(0x0a)
    if (lastBreak < 0) return { text: '', end: start }
    let text = buffer.toString('utf-8', 0, lastBreak)
    if (start > 0) {
      // The read started mid-line; drop the partial first line.
      const firstBreak = text.indexOf('\n')
      text = firstBreak >= 0 ? text.slice(firstBreak + 1) : ''
    }
    return { text: text.split('\n').slice(-lines).join('\n'), end: start + lastBreak + 1 }
  } finally {
    await handle.close()
  }
}

/**
 * The whole lines at the start of `chunk`, without the final newline, and how
 * many bytes they take. Null when the chunk holds no complete line yet. A
 * chunk of `limit` bytes with no newline is one line longer than a chunk: it
 * is passed on in pieces instead of never.
 */
export function wholeLines(chunk: Buffer, limit: number): { text: string; bytes: number } | null {
  const lastBreak = chunk.lastIndexOf(0x0a)
  if (lastBreak >= 0) return { text: chunk.toString('utf-8', 0, lastBreak), bytes: lastBreak + 1 }
  if (chunk.length >= limit) return { text: chunk.toString('utf-8'), bytes: chunk.length }
  return null
}
