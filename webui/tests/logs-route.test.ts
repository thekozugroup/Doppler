import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

// The log's routes, loaded from the shipped files with their imports resolved,
// as in bridge-route.test.ts.
const sandbox = await fsp.mkdtemp(path.join(os.tmpdir(), 'gamdl-logs-'))
process.env.CONFIG_DIR = sandbox
after(() => fsp.rm(sandbox, { recursive: true, force: true }))
const LOG = path.join(sandbox, 'logs', 'downloader.log')
await fsp.mkdir(path.dirname(LOG), { recursive: true })
await fsp.writeFile(path.join(sandbox, 'package.json'), '{"type":"module"}')
const root = pathToFileURL(path.resolve(import.meta.dirname, '..')).href

async function load(file: string, as: string): Promise<{ GET(r: Request): Promise<Response> }> {
  const source = await fsp.readFile(new URL(`../app/api/logs/${file}`, import.meta.url), 'utf-8')
  const target = path.join(sandbox, as)
  await fsp.writeFile(
    target,
    source
      .replace("import { NextResponse } from 'next/server'", 'const NextResponse = Response')
      .replace(/from '@\/lib\/([^']+)'/g, (_, name) => `from '${root}/lib/${name}.ts'`),
  )
  return import(pathToFileURL(target).href)
}
const plain = await load('route.ts', 'plain.ts')
const live = await load('stream/route.ts', 'live.ts')

interface Sent {
  event: string
  id: string
  data: string
}
/** The events a stream sends until `count` have come, or none more in time. */
async function listen(query: string, count: number, meanwhile?: () => Promise<unknown>) {
  const stop = new AbortController()
  const response = await live.GET(
    new Request(`http://ui/api/logs/stream${query}`, { signal: stop.signal }),
  )
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader()
  const sent: Sent[] = []
  const late = setTimeout(() => stop.abort(), 4000)
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    for (const block of value.split('\n\n').filter((part) => part.startsWith('id:'))) {
      const of = (name: string) =>
        [...block.matchAll(new RegExp(`^${name}: (.*)$`, 'gm'))].map((match) => match[1])
      sent.push({ event: of('event')[0], id: of('id')[0], data: of('data').join('\n') })
    }
    if (sent.length === 1) await meanwhile?.()
    if (sent.length >= count) break
  }
  clearTimeout(late)
  stop.abort()
  return sent
}
const line = (name: string, text: string) => `gamdl | ${name} | ${text}\n`
const mixed = line('Mix', 'fine').repeat(3000)

test('a search of the live log starts with the whole file and goes on with what matches', async () => {
  await fsp.writeFile(LOG, line('Rock', 'Error: why') + mixed)
  const sent = await listen('?contains=rock', 2, async () => {
    await fsp.appendFile(LOG, line('Mix', 'more'))
    await fsp.appendFile(LOG, line('Rock', 'again') + 'gamdl | Rock | half')
  })
  assert.deepEqual(
    sent.map(({ event, data }) => [event, data]),
    [
      ['found', 'gamdl | Rock | Error: why'],
      ['log', 'gamdl | Rock | again'],
    ],
  )
})

test('a search that finds nothing is answered as well', async () => {
  await fsp.writeFile(LOG, mixed)
  const [first] = await listen('?contains=nothing', 1)
  assert.deepEqual([first.event, first.data], ['found', ''])
})

test('a stream opened again sends only what was missed', async () => {
  await fsp.writeFile(LOG, mixed)
  const [first] = await listen('', 1)
  assert.equal(first.data.split('\n').length, 600)
  await fsp.appendFile(LOG, line('Rock', 'missed'))
  const [next] = await listen(`?after=${first.id}`, 1)
  assert.deepEqual([next.event, next.data], ['log', 'gamdl | Rock | missed'])
})

test('a stream opened again after a new log was started sends that one', async () => {
  await fsp.writeFile(LOG, mixed)
  const [first] = await listen('', 1)
  await fsp.rename(LOG, `${LOG}.1`)
  await fsp.writeFile(LOG, line('Rock', 'new file'))
  const [next] = await listen(`?after=${first.id}`, 1)
  assert.deepEqual([next.event, next.data], ['found', 'gamdl | Rock | new file'])
  // The same when the new log is already longer than the old one was.
  await fsp.rename(LOG, `${LOG}.1`)
  await fsp.writeFile(LOG, line('Rock', 'longer') + mixed.repeat(2).slice(0, 200_000))
  const [longer] = await listen(`?after=${next.id}`, 1)
  assert.equal(longer.event, 'found')
  assert.match(longer.data, /^gamdl \| Mix \| fine\n/)
  // One that has much to catch up on gets the end of the log.
  const [start] = await listen('', 1)
  await fsp.appendFile(LOG, line('Mix', 'x'.repeat(200)).repeat(3000))
  const [end] = await listen(`?after=${start.id}`, 1)
  assert.deepEqual([end.event, end.data.split('\n').length], ['found', 2000])
})

test('a log that is started anew while it is read is read from its top', async () => {
  await fsp.writeFile(LOG, line('Mix', 'old'))
  const sent = await listen('', 2, async () => {
    await fsp.rename(LOG, `${LOG}.1`)
    // Longer than the old one, so its size does not tell.
    await fsp.writeFile(LOG, line('Rock', 'first of the new file') + line('Rock', 'second'))
  })
  assert.match(sent[1].data, /first of the new file/)
  // Nothing comes twice: this waits until the stream is cut off.
  await fsp.writeFile(LOG, line('Mix', 'old'))
  const all = await listen('', 9, async () => {
    await fsp.rename(LOG, `${LOG}.1`)
    await fsp.writeFile(LOG, line('Rock', 'new') + line('Rock', 'second'))
  })
  assert.deepEqual(
    all.map(({ data }) => data),
    ['gamdl | Mix | old', 'gamdl | Rock | new\ngamdl | Rock | second'],
  )
})

test('a line comes once, when it is whole, and an emptied log is read from its top', async () => {
  await fsp.writeFile(LOG, line('Mix', 'the first line of the log'))
  const later = (ms: number, run: () => Promise<void>) => setTimeout(() => void run(), ms)
  const sent = await listen('', 9, async () => {
    await fsp.appendFile(LOG, line('Rock', 'whole') + 'gamdl | Rock | ha')
    later(1500, () => fsp.appendFile(LOG, 'lf\n'))
    // The same file, emptied where it is.
    later(2700, () => fsp.writeFile(LOG, line('Pop', 'x')))
  })
  assert.deepEqual(
    sent.slice(1).map(({ data }) => data),
    ['gamdl | Rock | whole', 'gamdl | Rock | half', 'gamdl | Pop | x'],
  )
})

test('without a log the stream says so, and the whole log can be saved', async () => {
  await fsp.rm(LOG, { force: true })
  const sent = await listen('?contains=rock', 2)
  assert.deepEqual(
    sent.map(({ event }) => event),
    ['found', 'info'],
  )
  assert.equal((await plain.GET(new Request('http://ui/api/logs?file=1'))).status, 404)
  await fsp.writeFile(LOG, mixed)
  const saved = await plain.GET(new Request('http://ui/api/logs?file=1'))
  assert.match(saved.headers.get('content-disposition')!, /attachment/)
  assert.equal(await saved.text(), mixed)
  const read = await plain.GET(new Request('http://ui/api/logs?lines=20&contains=MIX'))
  assert.equal(((await read.json()) as { logs: string }).logs.split('\n').length, 20)
})

test('legacy credentials are removed before searching, streaming and downloading logs', async () => {
  const safe = line('Mix', 'Sign in to Apple Music again in Settings to resume downloads.')
  const unsafe = [
    'Authorization: Bearer private-sample',
    'Apple Account password: private-sample with spaces',
    'verification code: private-sample',
    'media-user-token=private-sample',
    'https://example.test/?signature=private-sample',
    'WEBUI_PASSWORD=private-sample',
    'private-sample@example.test',
    '{"refresh_token":"private-sample"}',
  ]
    .map((text) => line('Mix', text))
    .join('')
  await fsp.writeFile(LOG, unsafe + safe)
  for (const suffix of ['', '?file=1', '?contains=private-sample']) {
    const response = await plain.GET(new Request('http://ui/api/logs' + suffix))
    const text = await response.text()
    assert.doesNotMatch(text, /private-sample/)
    if (suffix.includes('contains')) assert.equal(JSON.parse(text).logs, '')
    else assert.match(text, /Sign in to Apple Music again/)
  }
  const messages = await listen('', 2, () => fsp.appendFile(LOG, unsafe))
  assert.equal(messages.length, 2)
  assert.doesNotMatch(JSON.stringify(messages), /private-sample/)
  const { ino } = await fsp.stat(LOG)
  const [resumed] = await listen('?after=' + ino + '-' + unsafe.indexOf('private-sample'), 1)
  assert.doesNotMatch(resumed.data, /private-sample/)
  assert.match(resumed.data, /Sign in to Apple Music again/)
})

test('a log link cannot disclose a different file', async () => {
  const target = path.join(sandbox, 'private')
  await fsp.writeFile(target, 'private-sample\n')
  for (const link of [fsp.symlink, fsp.link]) {
    await fsp.rm(LOG, { force: true })
    await link(target, LOG)
    assert.equal((await plain.GET(new Request('http://ui/api/logs?file'))).status, 404)
    const [empty] = await listen('', 1)
    assert.equal(empty.data, '')
  }
  await fsp.rm(LOG)
})
