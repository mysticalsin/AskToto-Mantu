import { isTlsInspectionError } from '../features/custom-mcp/session'
import { installSystemCaTrust, isSystemCaTrustSettled } from './system-ca'

/**
 * On-demand OS trust for main-process fetch (CA-DEFER).
 *
 * Installing the OS root set costs a synchronous keychain read plus a parse of every root, so it no longer runs on the
 * boot critical path (see installProxyAwareFetch). The boot-idle hook installs it shortly after first show; this wrapper
 * covers the request that races ahead of that hook: when a request fails with a TLS trust error and the OS trust has not
 * been installed yet, install it now and replay that request exactly once.
 *
 * Invariants:
 *   - At most one retry per call, never a loop. A second trust error after the install is surfaced as-is.
 *   - Only a replayable request is retried: no body, or a string / ArrayBuffer / typed array / URLSearchParams body, or a
 *     Request without a body. A stream, Blob, FormData or any other body is never replayed.
 *   - Only when the install actually changed the trust (status `installed`); an empty or unsupported store retries nothing.
 *   - Non-TLS errors pass through untouched.
 */
type FetchFn = typeof globalThis.fetch

function isReplayableBody(body: unknown): boolean {
  if (body === undefined || body === null) return true
  if (typeof body === 'string') return true
  if (body instanceof URLSearchParams) return true
  return body instanceof ArrayBuffer || ArrayBuffer.isView(body)
}

function isReplayable(input: Parameters<FetchFn>[0], init: Parameters<FetchFn>[1]): boolean {
  if (init && 'body' in init && !isReplayableBody(init.body)) return false
  if (typeof Request !== 'undefined' && input instanceof Request) return input.body === null
  return true
}

export interface TrustRetryDeps {
  isSettled: () => boolean
  install: () => { status: string }
}

const defaultDeps: TrustRetryDeps = { isSettled: isSystemCaTrustSettled, install: installSystemCaTrust }

export function withOsTrustRetry(base: FetchFn, deps: TrustRetryDeps = defaultDeps): FetchFn {
  return (async (input, init) => {
    try {
      return await base(input, init)
    } catch (e) {
      if (!isTlsInspectionError(e) || deps.isSettled() || !isReplayable(input, init)) throw e
      if (deps.install().status !== 'installed') throw e
      return await base(input, init)
    }
  }) as FetchFn
}

const WRAPPED = Symbol.for('metis.osTrustRetryFetch')

/** Wrap globalThis.fetch once; later calls are no-ops, so a re-run never stacks wrappers. */
export function installOsTrustRetryFetch(target: { fetch: FetchFn } = globalThis): void {
  if ((target.fetch as unknown as Record<symbol, unknown>)[WRAPPED]) return
  const wrapped = withOsTrustRetry(target.fetch.bind(target))
  ;(wrapped as unknown as Record<symbol, unknown>)[WRAPPED] = true
  target.fetch = wrapped
}
