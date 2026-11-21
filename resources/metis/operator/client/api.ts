/**
 * Session + fetch helper. Mutations and reads send the HttpOnly session cookie
 * (`credentials: 'include'`). The bearer is not read from a header or a JSON body.
 */

export function looksLikeAccessHtml(text: string): boolean {
  var t = String(text || '').toLowerCase()
  return t.indexOf('<!doctype') >= 0 || t.indexOf('<html') >= 0 || t.indexOf('cf-access') >= 0
}

async function ensureSession(): Promise<void> {
  try {
    await fetch('/session', {
      method: 'GET',
      credentials: 'include',
      headers: { accept: 'application/json' }
    })
  } catch (e) {}
}

export async function api(path: string, body?: unknown): Promise<any> {
  await ensureSession()
  var r: Response
  var headers: Record<string, string> = { accept: 'application/json' }
  if (body) headers['content-type'] = 'application/json'
  try {
    r = await fetch(path, {
      method: body ? 'POST' : 'GET',
      credentials: 'include',
      headers: headers,
      body: body ? JSON.stringify(body) : undefined
    })
  } catch (e) {
    return { ok: false, error: 'network failed' }
  }
  var text = await r.text()
  try {
    return JSON.parse(text)
  } catch (e) {
    if (!text || looksLikeAccessHtml(text)) {
      return { ok: false, error: 'Access required. Sign in with Cloudflare Access and retry Add.' }
    }
    return { ok: false, error: text.slice(0, 180) || 'HTTP ' + r.status }
  }
}
