/*
 * The Model Context Protocol, as far as a server that only offers tools needs
 * it: JSON-RPC 2.0 over HTTP POST, one JSON answer per request, no stream and
 * no session. https://modelcontextprotocol.io/specification
 */
import { BodyTooLarge, readBody } from '../body.ts'

/** The most bytes one POST may carry. */
export const MAX_REQUEST_BYTES = 100_000

/**
 * The JSON of one POST, or the error to answer it with. A body over the limit
 * is not a parse error: the client is told the size, with HTTP 413. A body
 * that is not sent as JSON is not read at all, with HTTP 415: a web page can
 * post text or a form to another site without asking, but not JSON.
 */
export async function readRequest(
  request: Request,
  max = MAX_REQUEST_BYTES,
): Promise<{ body: unknown } | { status: number; code: number; message: string }> {
  const type = (request.headers.get('content-type') || '').split(';')[0].trim().toLowerCase()
  if (type !== 'application/json')
    return { status: 415, code: -32600, message: 'Content-Type must be application/json.' }
  try {
    return { body: JSON.parse(await readBody(request, max)) }
  } catch (error) {
    return error instanceof BodyTooLarge
      ? { status: 413, code: -32600, message: `Request larger than ${Math.round(max / 1000)} KB.` }
      : { status: 400, code: -32700, message: 'Parse error.' }
  }
}

export const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']

/**
 * The MCP-Protocol-Version header a client sends after initialize. A client
 * that sends none is taken at its word (older clients do not send it); one
 * that names a revision this server does not speak is refused with HTTP 400.
 */
export const protocolHeaderProblem = (value: string | null): string | null =>
  value === null || PROTOCOL_VERSIONS.includes(value.trim())
    ? null
    : `Unsupported MCP-Protocol-Version: ${value.trim().slice(0, 40) || '(empty)'}. This server speaks ${PROTOCOL_VERSIONS.join(', ')}.`

export interface ToolDefinition {
  name: string
  title: string
  description: string
  inputSchema: Record<string, unknown>
  /** The shape of structuredContent, for a tool whose result is an object. */
  outputSchema?: Record<string, unknown>
  annotations: {
    readOnlyHint: boolean
    destructiveHint?: boolean
    idempotentHint?: boolean
    openWorldHint?: boolean
  }
}

export interface ToolResult {
  content: Array<{ type: 'text'; text: string }>
  /** The same object as the JSON in `content`, when the result is an object. */
  structuredContent?: Record<string, unknown>
  isError?: boolean
}

/** The name of this server as a client shows it to a person. */
export const SERVER_TITLE = 'Doppler'

export interface RpcHost {
  name: string
  /** Shown to a person in place of `name`. SERVER_TITLE when left out. */
  title?: string
  version: string
  instructions: string
  tools: ToolDefinition[]
  call(name: string, args: Record<string, unknown>): Promise<ToolResult>
}

type Id = string | number | null
const answer = (id: Id, result: unknown) => ({ jsonrpc: '2.0', id, result })
const failure = (id: Id, code: number, message: string) => ({
  jsonrpc: '2.0',
  id,
  error: { code, message },
})

/**
 * The answer to one message, or null for a notification or a response from
 * the client, which get none (HTTP 202 with no body).
 */
export async function handleMessage(message: unknown, host: RpcHost): Promise<object | null> {
  if (!message || typeof message !== 'object' || Array.isArray(message))
    return failure(null, -32600, 'Invalid request.')
  const { jsonrpc, id, method, params } = message as {
    jsonrpc?: unknown
    id?: Id
    method?: unknown
    params?: unknown
  }
  // An id is a string or a number. Anything else cannot be echoed back safely.
  const idOk = id === undefined || typeof id === 'string' || typeof id === 'number'
  if (!idOk) return failure(null, -32600, 'Invalid request: id must be a string or a number.')
  if (jsonrpc !== '2.0')
    return failure(id ?? null, -32600, 'Invalid request: jsonrpc must be "2.0".')
  if (typeof method !== 'string') {
    // A response from the client (result or error, no method). This server
    // asks clients nothing, so there is nothing to do with it; like a
    // notification it gets no answer.
    const isResponse = 'result' in message || 'error' in message
    return id === undefined || isResponse ? null : failure(id ?? null, -32600, 'Invalid request.')
  }
  if (id === undefined) return null
  const given = params && typeof params === 'object' ? (params as Record<string, unknown>) : {}
  switch (method) {
    case 'initialize': {
      const asked = typeof given.protocolVersion === 'string' ? given.protocolVersion : ''
      return answer(id, {
        protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
        capabilities: { tools: {} },
        serverInfo: { name: host.name, title: host.title || SERVER_TITLE, version: host.version },
        instructions: host.instructions,
      })
    }
    case 'ping':
      return answer(id, {})
    case 'tools/list':
      return answer(id, { tools: host.tools })
    case 'tools/call': {
      const name = typeof given.name === 'string' ? given.name : ''
      if (!host.tools.some((tool) => tool.name === name))
        return failure(id, -32602, `Unknown tool: ${name || '(none)'}`)
      // Left out, arguments are none. Given, they are an object: a list or a
      // text is a mistake of the caller, not a call without arguments.
      const raw = given.arguments
      if (raw !== undefined && raw !== null && (typeof raw !== 'object' || Array.isArray(raw)))
        return failure(id, -32602, 'Invalid params: arguments must be an object.')
      return answer(id, await host.call(name, (raw ?? {}) as Record<string, unknown>))
    }
    default:
      return failure(id, -32601, `Method not found: ${method}`)
  }
}
