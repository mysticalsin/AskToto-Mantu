import { BODY_CAP_BYTES } from './contract'

const HSTS = 'max-age=31536000; includeSubDomains'

export function securityHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return {
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
    'strict-transport-security': HSTS,
    'referrer-policy': 'no-referrer',
    ...extra
  }
}

export function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: securityHeaders({
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store'
    })
  })
}

export function emptyResponse(status: number): Response {
  return new Response(null, { status, headers: securityHeaders() })
}

export function bearerToken(request: Request): string | null {
  const match = /^Bearer\s+(\S+)$/i.exec((request.headers.get('authorization') ?? '').trim())
  return match ? match[1] : null
}

/** Drop a body that must not be parsed. A stream body is pulled on the next turn unless cancelled first. */
export function releaseUnread(request: Request): void {
  if (!request.body || request.bodyUsed) return
  void request.body.cancel().catch(() => undefined)
}

export async function readJson(
  request: Request
): Promise<{ ok: true; value: unknown } | { ok: false; status: number; error: string }> {
  const type = (request.headers.get('content-type') ?? '').toLowerCase()
  const media = type.split(';')[0]?.trim() ?? ''
  if (media !== 'application/json') return { ok: false, status: 415, error: 'unsupported_media' }
  const reader = request.body?.getReader()
  if (!reader) return { ok: false, status: 400, error: 'bad_request' }
  const chunks: Uint8Array[] = []
  let total = 0
  while (true) {
    const step = await reader.read()
    if (step.done) break
    total += step.value.byteLength
    if (total > BODY_CAP_BYTES) {
      await reader.cancel()
      return { ok: false, status: 413, error: 'too_large' }
    }
    chunks.push(step.value)
  }
  const text = new TextDecoder().decode(concat(chunks))
  if (!text) return { ok: false, status: 400, error: 'bad_request' }
  try {
    return { ok: true, value: JSON.parse(text) as unknown }
  } catch {
    return { ok: false, status: 400, error: 'bad_request' }
  }
}

function concat(chunks: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0))
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.byteLength
  }
  return out
}
