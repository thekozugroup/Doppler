// Settings live in /config/settings.json and nowhere else. The old webui.env
// side-channel is gone: nothing reads it anymore, so writing it would only
// preserve a second source of truth that can drift.
import { NextResponse } from 'next/server'
import { configMessage } from '@/lib/fsx'
import { readJson } from '@/lib/body'
import { requestReload } from '@/lib/control'
import { readSettings, validateSettingsInput, writeSettings } from '@/lib/settings'
import { errorDetail } from '@/lib/utils'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function GET() {
  try {
    return NextResponse.json(await readSettings(), {
      headers: { 'Cache-Control': 'no-store' },
    })
  } catch (error) {
    return NextResponse.json(
      {
        error: configMessage(
          error,
          'Settings could not be read. Check that the config folder is readable, then try again.',
        ),
        detail: errorDetail(error),
      },
      { status: 500 },
    )
  }
}

export async function POST(request: Request) {
  let payload: unknown
  try {
    payload = await readJson(request)
  } catch (error) {
    return NextResponse.json(
      {
        error: 'The web UI could not read that request. Reload the page, then try again.',
        detail: errorDetail(error),
      },
      { status: 400 },
    )
  }

  const errors = validateSettingsInput(payload)
  if (errors.length) {
    return NextResponse.json(
      { error: `These settings were not saved: ${errors.join('; ')}.`, detail: errors.join('; ') },
      { status: 400 },
    )
  }

  try {
    const saved = await writeSettings(payload)
    // Wake the daemon so the new settings apply to the next action, not the
    // one after the current sleep ends.
    let reloadRequested = true
    try {
      await requestReload()
    } catch {
      reloadRequested = false
    }
    return NextResponse.json({ ...saved, reloadRequested })
  } catch (error) {
    return NextResponse.json(
      {
        error: configMessage(
          error,
          'Settings were not saved because the web UI could not write to its config folder. Check that the folder is writable, then try again.',
        ),
        detail: errorDetail(error),
      },
      { status: 500 },
    )
  }
}
