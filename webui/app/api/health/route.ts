import { NextResponse } from 'next/server'
import pkg from '@/package.json'
import { heartbeatAlive, readHeartbeat } from '@/lib/store'
import { errorDetail } from '@/lib/utils'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function GET() {
  try {
    const beat = await readHeartbeat()
    return NextResponse.json({
      ok: true,
      version: pkg.version,
      downloader: {
        alive: heartbeatAlive(beat),
        lastHeartbeat: beat.iso || null,
        state: beat.state || null,
        cycle: beat.cycle ?? null,
      },
    })
  } catch (error) {
    return NextResponse.json({ ok: false, detail: errorDetail(error) }, { status: 500 })
  }
}
