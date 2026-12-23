/** The request carried more than the route accepts. */
export class BodyTooLarge extends Error {}

/**
 * Read a request body as text, giving up as soon as it exceeds `max` bytes.
 * `request.text()` would take in the whole upload before any check could run.
 */
export async function readBody(request: Request, max = 100_000): Promise<string> {
  const declared = Number(request.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > max) throw new BodyTooLarge()
  if (!request.body) return ''
  const reader = request.body.getReader()
  const decoder = new TextDecoder()
  let size = 0
  let text = ''
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > max) {
      await reader.cancel().catch(() => undefined)
      throw new BodyTooLarge()
    }
    text += decoder.decode(value, { stream: true })
  }
  return text + decoder.decode()
}

/** The body parsed as JSON. Throws BodyTooLarge, or a SyntaxError for anything unreadable. */
export async function readJson(request: Request, max = 100_000): Promise<unknown> {
  return JSON.parse(await readBody(request, max))
}
