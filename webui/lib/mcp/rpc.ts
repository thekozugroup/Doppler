/*
 * The Model Context Protocol, as far as a server that only offers tools needs
 * it: JSON-RPC 2.0 over HTTP POST, one JSON answer per request, no stream and
 * no session. https://modelcontextprotocol.io/specification
 */
export const PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05']

export interface ToolDefinition {
  name: string
  title: string
  description: string
  inputSchema: Record<string, unknown>
  annotations: {
    readOnlyHint: boolean
    destructiveHint?: boolean
    idempotentHint?: boolean
    openWorldHint?: boolean
  }
}

export interface ToolResult {
  content: Array<{ type: 'text'; text: string }>
  isError?: boolean
}

export interface RpcHost {
  name: string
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

/** The answer to one message, or null for a notification, which gets none. */
export async function handleMessage(message: unknown, host: RpcHost): Promise<object | null> {
  if (!message || typeof message !== 'object' || Array.isArray(message))
    return failure(null, -32600, 'Invalid request.')
  const { id, method, params } = message as { id?: Id; method?: unknown; params?: unknown }
  if (typeof method !== 'string')
    // A response from the client to something this server never asked.
    return id === undefined ? null : failure(id ?? null, -32600, 'Invalid request.')
  if (id === undefined) return null
  const given = params && typeof params === 'object' ? (params as Record<string, unknown>) : {}
  switch (method) {
    case 'initialize': {
      const asked = typeof given.protocolVersion === 'string' ? given.protocolVersion : ''
      return answer(id, {
        protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
        capabilities: { tools: {} },
        serverInfo: { name: host.name, version: host.version },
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
      const args =
        given.arguments && typeof given.arguments === 'object' && !Array.isArray(given.arguments)
          ? (given.arguments as Record<string, unknown>)
          : {}
      return answer(id, await host.call(name, args))
    }
    default:
      return failure(id, -32601, `Method not found: ${method}`)
  }
}
