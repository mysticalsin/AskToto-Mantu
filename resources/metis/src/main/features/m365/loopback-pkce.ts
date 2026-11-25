/**
 * Loopback redirect receiver for the OAuth auth-code + PKCE flow (CAP-30).
 * Takes the code by form_post on the loopback, requires the state nonce, serves one static
 * page (never echoing request data), is single-flight, and times out after 5 minutes.
 */
import { createHash, randomBytes } from 'node:crypto'
import { listenLoopback, type LoopbackListener } from '../../loopback-form-post'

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

/**
 * The connect flow's receiver: the shared form_post loopback (loopback-form-post.ts: `http://localhost:<port>`, both
 * loopback families, one answer), plus the single-flight guard and the five minute limit.
 */
export async function startLoopback(opts: { state: string; timeoutMs?: number }): Promise<LoopbackSession> {
  if (inFlight) throw new Error('loopback busy')
  inFlight = true
  let resolveResult!: (r: LoopbackResult) => void
  const result = new Promise<LoopbackResult>((r) => {
    resolveResult = r
  })
  let timer: ReturnType<typeof setTimeout> | null = null
  let listener: LoopbackListener
  let done = false
  const finish = (r: LoopbackResult): void => {
    if (done) return
    done = true
    if (timer) clearTimeout(timer)
    inFlight = false
    listener?.close()
    resolveResult(r)
  }
  try {
    listener = await listenLoopback({ state: opts.state, page: () => PAGE })
  } catch (e) {
    inFlight = false
    throw e
  }
  void listener.answer.then((a) => finish(a.kind === 'code' ? { kind: 'code', code: a.code } : { kind: 'error', text: a.text }))
  timer = setTimeout(() => finish({ kind: 'timeout' }), opts.timeoutMs ?? LOOPBACK_TIMEOUT_MS)
  return { redirectUri: listener.redirectUri, result, cancel: () => finish({ kind: 'cancelled' }) }
}
