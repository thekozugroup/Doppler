// The downloader receives credentials only after it has locked the account.
// A pending verification holds a socket and an opaque browser-generated ID.
// No credentials, callbacks that capture credentials, or provider messages are stored.
import { timingSafeEqual } from 'node:crypto'
import { lstat } from 'node:fs/promises'
import { createConnection, type Socket } from 'node:net'
import { dirname } from 'node:path'
import { readJson } from './body.ts'

export type LoginState =
  | 'ready'
  | 'login-required'
  | 'secure-origin'
  | 'unavailable'
  | 'code'
  | 'cancelled'
  | 'expired'
  | 'invalid'
  | 'busy'
  | 'limited'
  | 'signed-in'
  | 'signed-out'
  | 'failed'

type Input =
  | { action: 'check' }
  | { action: 'start'; id: string; email: string; password: string }
  | { action: 'code'; id: string; code: string }
  | { action: 'cancel' | 'logout'; id: string }

function parse(value: unknown): Input | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const { action, id, email, password, code } = value as Record<string, unknown>
  if (action === 'check') return { action }
  if (typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id)) return null
  if (action === 'logout' || action === 'cancel') return { action, id }
  if (action === 'code' && typeof code === 'string' && /^[0-9]{6}$/.test(code))
    return { action, id, code }
  if (
    action === 'start' &&
    typeof email === 'string' &&
    email.length <= 320 &&
    /^[^\s@]+@[^\s@]+$/.test(email.trim()) &&
    typeof password === 'string' &&
    password.length > 0 &&
    password.length <= 1024 &&
    !/[\0\r\n]/.test(password) &&
    Buffer.byteLength(JSON.stringify([email, password])) <= 8192
  ) {
    return { action, id, email: email.trim(), password }
  }
  return null
}

/** Restrict password submission even when a reverse proxy permits other UI hosts. */
export function secureOrigin(headers: Headers): boolean {
  try {
    const raw = headers.get('origin')
    if (!raw || headers.get('sec-fetch-site') !== 'same-origin') return false
    const origin = new URL(raw)
    if (origin.origin !== raw) return false
    const host = headers.get('host')?.toLowerCase()
    const forwarded = headers.get('x-forwarded-host')?.toLowerCase()
    if (forwarded && forwarded !== origin.host) return false
    if (origin.protocol === 'http:') {
      return host === origin.host && ['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname)
    }
    if (origin.protocol !== 'https:' || headers.get('x-forwarded-proto') !== 'https') return false
    if (new URL(process.env.WEBUI_BASE_URL || '').origin !== raw) return false
    return (
      host === origin.host ||
      (forwarded === origin.host && /^(1|true|yes)$/i.test(process.env.WEBUI_TRUST_PROXY || ''))
    )
  } catch {
    return false
  }
}

type Pending = { id: string; socket: Socket; waiting: boolean; timer?: NodeJS.Timeout }

/** One request/response on a local stream. Replies are single, fixed bytes. */
function exchange(socket: Socket, frame: Buffer, signal: AbortSignal): Promise<string> {
  return new Promise((resolve) => {
    const done = (reply: string) => {
      clearTimeout(timer)
      socket.off('data', data)
      socket.off('close', abort)
      signal.removeEventListener('abort', abort)
      resolve(reply)
    }
    const abort = () => {
      socket.destroy()
      done('U')
    }
    const data = (bytes: Buffer) => done(bytes.length === 1 ? bytes.toString('latin1') : 'U')
    const timer = setTimeout(abort, 55_000)
    if (signal.aborted || socket.destroyed) {
      frame.fill(0)
      abort()
      return
    }
    signal.addEventListener('abort', abort, { once: true })
    socket.once('close', abort)
    socket.once('data', data)
    socket.write(frame, () => {
      frame.fill(0)
    })
  })
}

export class DownloadLogin {
  private path: string
  private codeLifetime: number
  private active?: Pending
  private attempts: number[] = []

  constructor(path = '/run/doppler/auth.sock', codeLifetime = 120_000) {
    this.path = path
    this.codeLifetime = codeLifetime
  }

  private async available(): Promise<boolean> {
    try {
      const [directory, socket] = await Promise.all([lstat(dirname(this.path)), lstat(this.path)])
      const user = process.geteuid?.()
      return (
        directory.isDirectory() &&
        directory.uid === user &&
        (directory.mode & 0o777) === 0o700 &&
        socket.isSocket() &&
        socket.uid === user &&
        (socket.mode & 0o777) === 0o600
      )
    } catch {
      return false
    }
  }

  private close(pending: Pending) {
    if (this.active === pending) this.active = undefined
    clearTimeout(pending.timer)
    pending.socket.destroy()
  }

  async run(input: Input, signal: AbortSignal): Promise<LoginState> {
    if (input.action === 'check') return (await this.available()) ? 'ready' : 'unavailable'
    let pending: Pending
    if (input.action === 'cancel' || input.action === 'code') {
      if (!this.active || !timingSafeEqual(Buffer.from(input.id), Buffer.from(this.active.id)))
        return 'expired'
      pending = this.active
      if (input.action === 'cancel') {
        this.close(pending)
        return 'cancelled'
      }
      if (!pending.waiting) return 'expired'
      pending.waiting = false
      clearTimeout(pending.timer)
    } else {
      if (!(await this.available()) || signal.aborted) return 'unavailable'
      if (this.active) return 'busy'
      this.attempts = this.attempts.filter((time) => Date.now() - time < 600_000)
      if (input.action === 'start' && this.attempts.length >= 5) return 'limited'
      const socket = createConnection(this.path)
      pending = { id: input.id, socket, waiting: false }
      this.active = pending
      socket.on('error', () => socket.destroy())
      socket.once('close', () => this.close(pending))
    }

    try {
      const socket = pending.socket
      let reply: string
      if (input.action === 'start') {
        reply = await exchange(socket, Buffer.from('S'), signal)
        if (reply === 'A') return 'signed-in'
        if (reply === 'R') {
          this.attempts.push(Date.now())
          const payload = Buffer.from(JSON.stringify([input.email, input.password]) + '\n')
          reply = await exchange(socket, payload, signal)
          if (reply === '2' && !socket.destroyed && !signal.aborted) {
            pending.waiting = true
            pending.timer = setTimeout(() => this.close(pending), this.codeLifetime)
            pending.timer.unref()
            return 'code'
          }
        } else if (reply === '+') {
          return 'unavailable'
        }
      } else {
        const frame = input.action === 'code' ? input.code + '\n' : 'L'
        reply = await exchange(socket, Buffer.from(frame), signal)
      }
      if (reply === 'B') return 'busy'
      if (reply === 'F') return 'failed'
      if (reply !== '+') return 'unavailable'
      if (input.action === 'logout') return 'signed-out'
      this.attempts = []
      return 'signed-in'
    } finally {
      if (!pending.waiting) this.close(pending)
    }
  }
}

const shared = globalThis as unknown as { __dopplerLogin?: DownloadLogin }
const login = (shared.__dopplerLogin ??= new DownloadLogin())

export async function handleLogin(
  request: Request,
  owner: () => Promise<boolean>,
  relay = login,
): Promise<Response> {
  const answer = (state: LoginState, status = 200) =>
    Response.json(
      { state },
      {
        status,
        headers: { 'Cache-Control': 'private, no-store', Pragma: 'no-cache' },
      },
    )
  try {
    if (
      request.method !== 'POST' ||
      new URL(request.url).search ||
      request.headers.get('content-type')?.toLowerCase() !== 'application/json' ||
      request.headers.get('x-doppler-account') !== '1'
    )
      return answer('invalid', 400)
    if (!secureOrigin(request.headers)) return answer('secure-origin', 403)
    if (!(await owner())) return answer('login-required', 403)
    const input = parse(await readJson(request, 10_000).catch(() => null))
    if (!input) return answer('invalid', 400)
    return answer(await relay.run(input, request.signal))
  } catch {
    return answer('unavailable', 503)
  }
}
