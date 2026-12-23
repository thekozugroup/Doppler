import { NextResponse } from 'next/server'

import { readBody } from '@/lib/body'
import { handleMessage, protocolHeaderProblem } from '@/lib/mcp/rpc'
import { callTool, INSTRUCTIONS, TOOLS } from '@/lib/mcp/tools'
import pkg from '@/package.json'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 300

/*
 * A Model Context Protocol endpoint, so an agent can check on the system,
 * retry what failed, and bring what needs a decision to the person. It is
 * behind the same sign-in as every other route (see proxy.ts): with
 * WEBUI_AUTH_TOKEN set, a client sends it as a Bearer token.
 *
 * Each POST carries one JSON-RPC message and gets one JSON answer. There is
 * no stream and no session, so GET and DELETE answer 405, as the protocol
 * allows.
 */
const host = {
  name: 'gamdl',
  version: pkg.version,
  instructions: INSTRUCTIONS,
  tools: TOOLS,
  call: callTool,
}
const headers = { 'Cache-Control': 'no-store' }
const MAX_BATCH = 20

export async function POST(request: Request) {
  const version = protocolHeaderProblem(request.headers.get('mcp-protocol-version'))
  if (version)
    return NextResponse.json(
      { jsonrpc: '2.0', id: null, error: { code: -32600, message: version } },
      { status: 400, headers },
    )
  let body: unknown
  try {
    body = JSON.parse(await readBody(request, 100_000))
  } catch {
    return NextResponse.json(
      { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error.' } },
      { status: 400, headers },
    )
  }
  // Older clients may send several messages in one array.
  if (Array.isArray(body)) {
    // A batch is answered in order, one message at a time, and is kept small:
    // each message may start a check or a search.
    if (body.length === 0 || body.length > MAX_BATCH)
      return NextResponse.json(
        {
          jsonrpc: '2.0',
          id: null,
          error: {
            code: -32600,
            message: `A batch must hold between 1 and ${MAX_BATCH} messages.`,
          },
        },
        { status: 400, headers },
      )
    const answers = []
    for (const message of body) {
      const answer = await handleMessage(message, host)
      if (answer) answers.push(answer)
    }
    return answers.length
      ? NextResponse.json(answers, { headers })
      : new NextResponse(null, { status: 202, headers })
  }
  const answer = await handleMessage(body, host)
  // A notification gets no answer, only an acknowledgement.
  return answer
    ? NextResponse.json(answer, { headers })
    : new NextResponse(null, { status: 202, headers })
}

const noStream = () =>
  new NextResponse(null, { status: 405, headers: { ...headers, Allow: 'POST' } })
export const GET = noStream
export const DELETE = noStream
