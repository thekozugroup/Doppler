// The verifier model: any OpenAI-compatible chat endpoint, asked one narrow
// question — is this recording the original release?
//
// The model never touches a playlist. It can raise doubt, confirm a recording,
// or point at one of the candidates the music service already returned. It
// cannot introduce a recording, and anything it returns that does not parse to
// the expected shape is discarded, leaving the rule-based verdict in place.
import path from 'node:path'
import fs from 'node:fs/promises'
import { atomicWriteJson } from '../fsx.ts'
import { BRIDGE_DIR } from './storage.ts'
import type { Track, Verdict } from './types.ts'

export interface AiPreset {
  id: string
  name: string
  baseUrl: string
  /** A small, fast model to start from. The field stays editable. */
  model: string
  keyless?: boolean
  note?: string
}
export const AI_PRESETS: AiPreset[] = [
  {
    id: 'openrouter',
    name: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    model: 'openai/gpt-4o-mini',
  },
  { id: 'openai', name: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  {
    id: 'gemini',
    name: 'Google Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    model: 'gemini-2.5-flash',
  },
  {
    id: 'groq',
    name: 'Groq',
    baseUrl: 'https://api.groq.com/openai/v1',
    model: 'llama-3.3-70b-versatile',
  },
  {
    id: 'together',
    name: 'Together AI',
    baseUrl: 'https://api.together.xyz/v1',
    model: 'meta-llama/Llama-3.3-70B-Instruct-Turbo',
  },
  {
    id: 'mistral',
    name: 'Mistral',
    baseUrl: 'https://api.mistral.ai/v1',
    model: 'mistral-small-latest',
  },
  {
    id: 'deepseek',
    name: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
  },
  {
    id: 'ollama',
    name: 'Ollama (local)',
    baseUrl: 'http://localhost:11434/v1',
    model: 'llama3.1',
    keyless: true,
    note: 'From Docker, use the host address instead of localhost.',
  },
  {
    id: 'lmstudio',
    name: 'LM Studio (local)',
    baseUrl: 'http://localhost:1234/v1',
    model: '',
    keyless: true,
    note: 'From Docker, use the host address instead of localhost.',
  },
  { id: 'custom', name: 'Custom endpoint', baseUrl: '', model: '' },
]

export interface AiConfig {
  enabled: boolean
  preset: string
  baseUrl: string
  model: string
  apiKey: string
}
/** What the browser may see. The key never leaves the server. */
export interface AiStatus {
  enabled: boolean
  preset: string
  baseUrl: string
  model: string
  hasKey: boolean
}
const AI_FILE = path.join(BRIDGE_DIR, 'ai.json')
const EMPTY: AiConfig = { enabled: false, preset: 'openrouter', baseUrl: '', model: '', apiKey: '' }

export async function readAi(): Promise<AiConfig> {
  try {
    const saved = JSON.parse(await fs.readFile(AI_FILE, 'utf8')) as Partial<AiConfig>
    return {
      enabled: saved.enabled === true,
      preset: typeof saved.preset === 'string' ? saved.preset : 'custom',
      baseUrl: typeof saved.baseUrl === 'string' ? saved.baseUrl : '',
      model: typeof saved.model === 'string' ? saved.model : '',
      apiKey: typeof saved.apiKey === 'string' ? saved.apiKey : '',
    }
  } catch {
    // A missing or unreadable file means "not set up", never a crash: the
    // verifier is optional and the rules still run without it.
    return { ...EMPTY }
  }
}
export const aiStatus = (config: AiConfig): AiStatus => ({
  enabled: config.enabled,
  preset: config.preset,
  baseUrl: config.baseUrl,
  model: config.model,
  hasKey: Boolean(config.apiKey),
})
export function validBaseUrl(value: string): string {
  let url: URL
  try {
    url = new URL(value.trim())
  } catch {
    throw new Error('Enter the endpoint’s base URL, for example https://openrouter.ai/api/v1.')
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:')
    throw new Error('The endpoint URL must start with http:// or https://.')
  if (url.username || url.password)
    throw new Error('Put the API key in its own field, not in the URL.')
  return (url.origin + url.pathname).replace(/\/+$/, '')
}
export async function saveAi(input: Partial<AiConfig> & { clearKey?: boolean }): Promise<AiConfig> {
  const current = await readAi()
  const next: AiConfig = {
    enabled: input.enabled ?? current.enabled,
    preset: typeof input.preset === 'string' ? input.preset.slice(0, 40) : current.preset,
    baseUrl: input.baseUrl !== undefined ? validBaseUrl(input.baseUrl) : current.baseUrl,
    model: input.model !== undefined ? input.model.trim().slice(0, 200) : current.model,
    // An empty key field means "keep the saved key"; the browser never has it.
    apiKey: input.clearKey ? '' : input.apiKey?.trim() || current.apiKey,
  }
  // A saved key belongs to the endpoint it was saved for. Pointing the
  // verifier somewhere else must not send that key along.
  if (next.baseUrl !== current.baseUrl && !input.apiKey?.trim()) next.apiKey = ''
  if (next.enabled && (!next.baseUrl || !next.model))
    throw new Error('Enter a base URL and a model before turning the verifier model on.')
  await fs.mkdir(BRIDGE_DIR, { recursive: true, mode: 0o700 })
  await atomicWriteJson(AI_FILE, next, 0o600)
  return next
}

async function post(config: AiConfig, route: string, body?: unknown): Promise<unknown> {
  let response: Response
  try {
    response = await fetch(`${config.baseUrl}${route}`, {
      method: body ? 'POST' : 'GET',
      cache: 'no-store',
      signal: AbortSignal.timeout(60_000),
      headers: {
        'Content-Type': 'application/json',
        ...(config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    })
  } catch {
    throw new Error(
      `Could not reach ${new URL(config.baseUrl).host}. Check the URL, and that the machine that runs the web UI can reach it.`,
    )
  }
  if (response.status === 401 || response.status === 403)
    throw new Error('The endpoint rejected the API key. Check the key and its permissions.')
  if (response.status === 404)
    throw new Error(
      'The endpoint returned 404. Check the base URL (it usually ends in /v1) and the model name.',
    )
  if (response.status === 429)
    throw new Error('The endpoint’s rate limit or credit was reached. Try again later.')
  if (!response.ok) {
    const error = new Error(
      `The endpoint returned an error (${response.status}). Try again later, or check the endpoint’s own status page.`,
    ) as Error & {
      status?: number
    }
    error.status = response.status
    throw error
  }
  try {
    return await response.json()
  } catch {
    throw new Error(
      'The endpoint returned an unreadable response. Is this an OpenAI-compatible API?',
    )
  }
}
export async function listModels(config: AiConfig): Promise<string[]> {
  const body = (await post(config, '/models')) as { data?: Array<{ id?: unknown }> }
  if (!Array.isArray(body?.data))
    throw new Error('The endpoint did not return a model list. Type the model name instead.')
  return body.data
    .map((item) => item?.id)
    .filter((id): id is string => typeof id === 'string' && id.length > 0)
    .sort()
    .slice(0, 1000)
}
/** Pull the first JSON object out of a reply that may be wrapped in prose or fences. */
export function extractJson(text: string): unknown {
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  try {
    return JSON.parse(text.slice(start, end + 1))
  } catch {
    return null
  }
}
async function chat(config: AiConfig, system: string, user: string): Promise<unknown> {
  const request = {
    model: config.model,
    temperature: 0,
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: user },
    ],
  }
  let body: unknown
  try {
    body = await post(config, '/chat/completions', {
      ...request,
      response_format: { type: 'json_object' },
    })
  } catch (error) {
    // Some servers reject response_format or a fixed temperature outright.
    if (
      (error as { status?: number }).status !== 400 &&
      (error as { status?: number }).status !== 422
    )
      throw error
    body = await post(config, '/chat/completions', {
      model: request.model,
      messages: request.messages,
    })
  }
  const content = (body as { choices?: Array<{ message?: { content?: unknown } }> })?.choices?.[0]
    ?.message?.content
  if (typeof content !== 'string')
    throw new Error('The model returned no text. Try a different model.')
  return extractJson(content)
}
export async function testAi(config: AiConfig): Promise<string> {
  const [result] = await verifyTracks(
    [
      {
        track: {
          id: 'test',
          title: 'Billie Jean',
          artist: 'Michael Jackson',
          album: 'Number Ones',
          releaseDate: '2003',
        },
        candidates: [],
      },
    ],
    config,
  )
  if (!result)
    throw new Error(
      'The model replied, but not in the expected format. Try a larger or newer model.',
    )
  return result.status === 'suspect'
    ? `Working. ${config.model} flagged the test compilation and named ${result.originalAlbum || 'the original album'}${result.originalYear ? ` (${result.originalYear})` : ''}.`
    : `Connected, but ${config.model} did not flag a known compilation track. Consider a stronger model.`
}

const SYSTEM = `You verify that songs in a playlist are the ORIGINAL release: the original studio recording, by the original artist, on the album (or single) it first appeared on, with that original release year.
Not original: compilations, greatest hits, best-of sets, various-artists collections, soundtracks that merely reuse the song, live recordings, remixes, DJ mixes, covers, tributes, karaoke, re-recordings (including "Taylor's Version" style), demos, sped-up or slowed edits.
Still original: remasters and deluxe/expanded reissues of the original album, the single or radio edit released at the time, and the version that was itself the hit single.
You are given items. Each has the recording being checked and may have numbered candidates from the same music service.
Reply with JSON only: {"results":[{"n":<item number>,"original":true|false,"confidence":<0..1>,"issues":[<short reasons, empty if original>],"originalAlbum":<string or null>,"originalYear":<number or null>,"pick":<candidate number that is the original release, or null>}]}
Be conservative: if you do not recognise the song, use confidence below 0.5. Never invent albums or years you are unsure of; use null.`

const describe = (track: Track) =>
  JSON.stringify({
    title: track.title,
    artist: track.artist,
    album: track.album ?? null,
    released: track.releaseDate ?? null,
    seconds: track.duration ? Math.round(track.duration) : null,
  })

export interface AiItem {
  track: Track
  candidates: Track[]
}
export interface AiResult extends Verdict {
  /** Index into the item's candidates the model says is the original. */
  pick?: number
}
const CONFIDENT = 0.7
const BATCH = 15

/**
 * Ask the model about each item. The result array lines up with `items`;
 * an entry is undefined where the model was unsure or its reply was unusable.
 */
export async function verifyTracks(
  items: AiItem[],
  config: AiConfig,
): Promise<Array<AiResult | undefined>> {
  const results: Array<AiResult | undefined> = new Array(items.length).fill(undefined)
  for (let offset = 0; offset < items.length; offset += BATCH) {
    const batch = items.slice(offset, offset + BATCH)
    const prompt = batch
      .map((item, index) => {
        const candidates = item.candidates
          .map((candidate, n) => `  candidate ${n + 1}: ${describe(candidate)}`)
          .join('\n')
        return `item ${index + 1}: ${describe(item.track)}${candidates ? `\n${candidates}` : ''}`
      })
      .join('\n')
    const reply = (await chat(config, SYSTEM, prompt)) as { results?: unknown } | null
    if (!reply || !Array.isArray(reply.results)) continue
    for (const raw of reply.results as Array<Record<string, unknown>>) {
      if (!raw || typeof raw !== 'object') continue
      const n = Number(raw.n)
      const item = batch[n - 1]
      if (!Number.isInteger(n) || !item) continue
      if (typeof raw.original !== 'boolean') continue
      const confidence = Number(raw.confidence)
      if (!Number.isFinite(confidence) || confidence < CONFIDENT) continue
      const issues = Array.isArray(raw.issues)
        ? raw.issues
            .filter((value): value is string => typeof value === 'string')
            .map((value) => value.slice(0, 80))
            .slice(0, 4)
        : []
      const year = Number(raw.originalYear)
      const pick = Number(raw.pick)
      results[offset + n - 1] = {
        status: raw.original ? 'verified' : 'suspect',
        by: 'model',
        issues: raw.original ? [] : issues.length ? issues : ['Not the original release'],
        originalAlbum:
          typeof raw.originalAlbum === 'string' ? raw.originalAlbum.slice(0, 200) : undefined,
        originalYear: Number.isInteger(year) && year >= 1880 && year <= 2200 ? year : undefined,
        pick:
          Number.isInteger(pick) && pick >= 1 && pick <= item.candidates.length
            ? pick - 1
            : undefined,
      }
    }
  }
  return results
}
