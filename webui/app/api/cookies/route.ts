import { NextResponse } from 'next/server'
import { BodyTooLarge, readBody } from '@/lib/body'
import fsp from 'fs/promises'
import { atomicWriteText } from '@/lib/fsx'
import { APPLE_COOKIES_FILE, COOKIES_FILE } from '@/lib/paths'
import { readCookieStatus } from '@/lib/store'
import { errorDetail } from '@/lib/utils'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const MAX_COOKIE_BYTES = 1024 * 1024

function validateNetscape(content: string): string | null {
  if (!content.trim())
    return 'That file is empty. Export the cookies again and upload the new file.'
  // A Netscape jar is 7 tab-separated fields per cookie line.
  const cookieLines = content
    .split('\n')
    .filter((l) => l.trim() && !l.trimStart().startsWith('#'))
    .filter((l) => l.split('\t').length >= 7)
  if (!cookieLines.length) {
    return 'That file is not a cookies.txt export. Export it in Netscape format with a cookies.txt browser extension while signed in at music.apple.com.'
  }
  if (!content.includes('apple.com')) {
    return 'That file has no Apple cookies. Export it while music.apple.com is the open tab.'
  }
  return null
}

export async function GET() {
  try {
    return NextResponse.json(await readCookieStatus())
  } catch (error) {
    return NextResponse.json(
      {
        error:
          'Sign-in status could not be read. Check that the config folder is readable, then try again.',
        detail: errorDetail(error),
      },
      { status: 500 },
    )
  }
}

export async function POST(request: Request) {
  let content: string
  try {
    const type = request.headers.get('content-type') || ''
    // Refuse an oversized upload before reading it. A form adds a little
    // around the file, hence the allowance.
    if (Number(request.headers.get('content-length')) > MAX_COOKIE_BYTES + 4096)
      return NextResponse.json(
        {
          error:
            'That file is too large to be a cookies.txt export. Export the cookies for music.apple.com only.',
        },
        { status: 413 },
      )
    if (type.includes('multipart/form-data')) {
      const file = (await request.formData()).get('file')
      if (!(file instanceof File)) {
        return NextResponse.json(
          {
            error: 'Choose a cookies.txt file to upload.',
            detail: 'Send the export as a form field named "file".',
          },
          { status: 400 },
        )
      }
      if (file.size > MAX_COOKIE_BYTES) {
        return NextResponse.json(
          {
            error:
              'That file is too large to be a cookies.txt export. Export the cookies for music.apple.com only.',
            detail: `${file.size} bytes exceeds the ${MAX_COOKIE_BYTES} byte limit.`,
          },
          { status: 413 },
        )
      }
      content = await file.text()
    } else {
      content = await readBody(request, MAX_COOKIE_BYTES)
    }
  } catch (error) {
    // Too large: answered below, with the same words as a large file.
    if (error instanceof BodyTooLarge) content = ' '.repeat(MAX_COOKIE_BYTES + 1)
    else
      return NextResponse.json(
        { error: 'The upload could not be read. Try again.', detail: errorDetail(error) },
        { status: 400 },
      )
  }

  if (Buffer.byteLength(content, 'utf-8') > MAX_COOKIE_BYTES) {
    return NextResponse.json(
      {
        error:
          'That file is too large to be a cookies.txt export. Export the cookies for music.apple.com only.',
        detail: `Exceeds the ${MAX_COOKIE_BYTES} byte limit.`,
      },
      { status: 413 },
    )
  }
  const invalid = validateNetscape(content)
  if (invalid) {
    return NextResponse.json({ error: invalid }, { status: 400 })
  }

  try {
    // Both filenames, because gamdl accepts either depending on configuration.
    // 0600 because cookies are session credentials.
    await atomicWriteText(COOKIES_FILE, content, 0o600)
    await atomicWriteText(APPLE_COOKIES_FILE, content, 0o600)
    return NextResponse.json({
      files: ['cookies.txt', 'music.apple.com_cookies.txt'],
      status: await readCookieStatus(),
    })
  } catch (error) {
    return NextResponse.json(
      {
        error:
          'The file was not saved because the web UI could not write to its config folder. Check that the folder is writable, then try again.',
        detail: errorDetail(error),
      },
      { status: 500 },
    )
  }
}

export async function DELETE() {
  const removed: string[] = []
  try {
    for (const [file, label] of [
      [COOKIES_FILE, 'cookies.txt'],
      [APPLE_COOKIES_FILE, 'music.apple.com_cookies.txt'],
    ] as const) {
      const gone = await fsp
        .unlink(file)
        .then(() => true)
        .catch((error: NodeJS.ErrnoException) => {
          if (error.code === 'ENOENT') return false
          throw error
        })
      if (gone) removed.push(label)
    }
    return NextResponse.json({ removed })
  } catch (error) {
    return NextResponse.json(
      {
        error:
          'The sign-in was not removed because the web UI could not write to its config folder. Check that the folder is writable, then try again.',
        detail: errorDetail(error),
        removed,
      },
      { status: 500 },
    )
  }
}
