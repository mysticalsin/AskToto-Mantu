/**
 * Session gate for custom MCP calls (CAP-30): bounded concurrency (per server and global), queued calls that
 * honour abort, and per-server exponential backoff after repeated failures. Pure scheduling: it knows nothing
 * about hosts, tokens or payloads, and its errors carry no text from a server.
 */

export const SESSION_PER_SERVER_MAX = 2
export const SESSION_GLOBAL_MAX = 4
export const SESSION_FAILURES_BEFORE_BACKOFF = 3
export const SESSION_BACKOFF_BASE_MS = 1_000
export const SESSION_BACKOFF_MAX_MS = 5 * 60_000

/** The server is inside its backoff window; the call never started. */
export class SessionBackoffError extends Error {
  readonly code = 'ESESSIONBACKOFF'
  constructor() {
    super('server is in backoff')
    this.name = 'SessionBackoffError'
  }
}

/** The caller's signal aborted before the call started (or while it waited in the queue). */
export class SessionAbortedError extends Error {
  readonly code = 'ESESSIONABORTED'
  constructor() {
    super('call aborted')
    this.name = 'AbortError'
  }
}

/** The server's initialize result did not advertise the `tools` capability. */
export class ToolsCapabilityMissingError extends Error {
  constructor() {
    super('server does not advertise tools')
    this.name = 'ToolsCapabilityMissingError'
  }
}

/** The tool list ran past the page limit or the policy's tool limit. */
export class ToolListTooLargeError extends Error {
  constructor() {
    super('tool list too large')
    this.name = 'ToolListTooLargeError'
  }
}

export interface SessionGateOptions {
  perServer?: number
  global?: number
  failuresBeforeBackoff?: number
  backoffBaseMs?: number
  backoffMaxMs?: number
  now?(): number
}

interface Waiter {
  key: string
  start(): void
  cancel(): void
}

export function createSessionGate(options: SessionGateOptions = {}) {
  const perServer = options.perServer ?? SESSION_PER_SERVER_MAX
  const globalMax = options.global ?? SESSION_GLOBAL_MAX
  const threshold = options.failuresBeforeBackoff ?? SESSION_FAILURES_BEFORE_BACKOFF
  const base = options.backoffBaseMs ?? SESSION_BACKOFF_BASE_MS
  const cap = options.backoffMaxMs ?? SESSION_BACKOFF_MAX_MS
  const now = options.now ?? Date.now
  const servers = new Map<string, { active: number; failures: number; until: number }>()
  const queue: Waiter[] = []
  let active = 0

  const stateOf = (key: string) => {
    let s = servers.get(key)
    if (!s) {
      s = { active: 0, failures: 0, until: 0 }
      servers.set(key, s)
    }
    return s
  }

  function pump(): void {
    for (let i = 0; i < queue.length && active < globalMax; ) {
      const w = queue[i]!
      if (stateOf(w.key).active < perServer) {
        queue.splice(i, 1)
        w.start()
      } else i++
    }
  }

  function run<T>(key: string, task: (signal?: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (signal?.aborted) return Promise.reject(new SessionAbortedError())
    if (now() < stateOf(key).until) return Promise.reject(new SessionBackoffError())
    return new Promise<T>((resolve, reject) => {
      const onAbort = (): void => {
        const at = queue.indexOf(waiter)
        if (at >= 0) {
          queue.splice(at, 1)
          reject(new SessionAbortedError())
        }
      }
      const waiter: Waiter = {
        key,
        cancel: onAbort,
        start() {
          signal?.removeEventListener('abort', onAbort)
          const s = stateOf(key)
          // The window may have opened while this call waited.
          if (now() < s.until) {
            reject(new SessionBackoffError())
            queueMicrotask(pump)
            return
          }
          s.active++
          active++
          let result: Promise<T>
          try {
            result = task(signal)
          } catch (e) {
            result = Promise.reject(e)
          }
          result
            .then(
              (value) => {
                s.failures = 0
                s.until = 0
                resolve(value)
              },
              (error: unknown) => {
                // A caller's own abort is not the server's fault.
                if (!signal?.aborted) {
                  s.failures++
                  if (s.failures >= threshold) {
                    s.until = now() + Math.min(base * 2 ** Math.min(s.failures - threshold, 20), cap)
                  }
                }
                reject(error)
              }
            )
            .finally(() => {
              s.active--
              active--
              pump()
            })
        }
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      queue.push(waiter)
      pump()
    })
  }

  return { run }
}

export type SessionGate = ReturnType<typeof createSessionGate>

const TLS_INSPECTION_CODES = new Set([
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  // Measured on Windows behind mitmproxy: the proxy sends only its leaf, and Node reports the missing issuer this way.
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'CERT_UNTRUSTED'
])

/**
 * True when a failure (or one of its causes) is one of the TLS trust errors a corporate inspection proxy causes.
 * Matches the error CODE only; the message, host and certificate text are never read or returned.
 */
export function isTlsInspectionError(e: unknown): boolean {
  const seen = new Set<unknown>()
  for (let c: unknown = e; c instanceof Error && !seen.has(c); c = c.cause) {
    seen.add(c)
    const code = (c as { code?: unknown }).code
    if (typeof code === 'string' && TLS_INSPECTION_CODES.has(code)) return true
  }
  return false
}
