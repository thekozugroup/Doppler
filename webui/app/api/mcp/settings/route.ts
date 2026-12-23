import { NextResponse } from 'next/server'
import { readJson } from '@/lib/body'

import { readMcpConfig, saveMcpConfig } from '@/lib/mcp/config'
import { errorDetail } from '@/lib/utils'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const headers = { 'Cache-Control': 'no-store' }

/** What agents connected over MCP may do, for the Settings page. */
export async function GET() {
  return NextResponse.json(
    { ...(await readMcpConfig()), protected: Boolean(process.env.WEBUI_AUTH_TOKEN) },
    { headers },
  )
}

export async function PUT(request: Request) {
  try {
    const body = (await readJson(request, 10_000)) as { writes?: unknown }
    if (typeof body.writes !== 'boolean')
      return NextResponse.json(
        { error: 'The web UI sent a setting the server did not recognise. Reload the page.' },
        { status: 400 },
      )
    return NextResponse.json(await saveMcpConfig({ writes: body.writes }), { headers })
  } catch (error) {
    return NextResponse.json(
      {
        error:
          'The setting could not be saved. Check that the config folder is writable, then try again.',
        detail: errorDetail(error),
      },
      { status: 500 },
    )
  }
}
