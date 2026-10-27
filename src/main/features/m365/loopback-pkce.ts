/**
 * Loopback redirect receiver for the OAuth auth-code + PKCE flow (CAP-30).
 * Binds 127.0.0.1 on an ephemeral port, requires the state nonce, serves one static
 * page (never echoing request data), is single-flight, and times out after 5 minutes.
 */
import { createHash, randomBytes } from 'node:crypto'
import { createServer, type Server } from 'node:http'

export const LOOPBACK_TIMEOUT_MS = 300_000

export type LoopbackResult =
  | { kind: 'code'; code: string }
  /** `text` is the raw error description; callers classify it and must not log/surface it. */
  | { kind: 'error'; text: string }
  | { kind: 'timeout' }
  | { kind: 'cancelled' }

export interface LoopbackSession {
  redirectUri: string
  result: Promise<LoopbackResult>
  cancel(): void
}

export function newState(): string {
  return randomBytes(16).toString('hex')
}

export function newPkce(): { verifier: string; challenge: string } {
  const verifier = randomBytes(48).toString('base64url')
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') }
}

const PAGE =
  '<!doctype html><html><body style="font-family:system-ui;display:grid;place-items:center;height:100vh;margin:0"><p>You can close this window and return to Métis.</p></body></html>'

let inFlight = false

export async function startLoopback(opts: { state: string; timeoutMs?: number }): Promise<LoopbackSession> {
  if (inFlight) throw new Error('loopback busy')
  inFlight = true
  let resolveResult!: (r: LoopbackResult) => void
  const result = new Promise<LoopbackResult>((r) => {
    resolveResult = r
  })
  let server: Server | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  let done = false
  const finish = (r: LoopbackResult): void => {
    if (done) return
    done = true
    if (timer) clearTimeout(timer)
    inFlight = false
    server?.close()
    server?.closeAllConnections?.()
    resolveResult(r)
  }

  server = createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1')
    const code = url.searchParams.get('code')
    const err = url.searchParams.get('error_description') || url.searchParams.get('error')
    if (!code && !err) {
      res.writeHead(204)
      res.end()
      return
    }
    if (url.searchParams.get('state') !== opts.state) {
      res.writeHead(400, { 'Content-Type': 'text/plain' })
      res.end('Invalid state.')
      return
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
    res.end(PAGE)
    finish(code ? { kind: 'code', code } : { kind: 'error', text: err ?? '' })
  })

  try {
    await new Promise<void>((resolve, reject) => {
      server?.once('error', reject)
      server?.listen(0, '127.0.0.1', () => resolve())
    })
  } catch (e) {
    inFlight = false
    throw e
  }
  server.on('error', () => finish({ kind: 'error', text: '' }))
  const addr = server.address()
  const port = typeof addr === 'object' && addr ? addr.port : 0
  timer = setTimeout(() => finish({ kind: 'timeout' }), opts.timeoutMs ?? LOOPBACK_TIMEOUT_MS)
  return { redirectUri: `http://127.0.0.1:${port}`, result, cancel: () => finish({ kind: 'cancelled' }) }
}
