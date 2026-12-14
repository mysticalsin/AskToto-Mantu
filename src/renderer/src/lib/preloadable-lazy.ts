import { lazy, type ComponentType, type LazyExoticComponent } from 'react'

// React.lazy's own constraint; each view's props stay typed through T.
type AnyComponent = ComponentType<any>

export interface PreloadableView<T extends AnyComponent> {
  Component: LazyExoticComponent<T>
  /** Starts loading the chunk; resolves once it can render without suspending. Never rejects. */
  preload: () => Promise<void>
}

const CHUNK_RELOAD_KEY = 'metis:chunk-reload-at'
const CHUNK_RELOAD_COOLDOWN_MS = 15_000
const CHUNK_ERROR_RE =
  /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|Unable to preload CSS/i

/** True when an error came from a stale or missing Vite dynamic-import chunk (e.g. after a rebuild or update). */
export function isChunkLoadError(error: unknown): boolean {
  const msg = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  return CHUNK_ERROR_RE.test(msg)
}

/**
 * Performs a guarded one-shot renderer reload when a dynamic chunk hash went stale.
 * Returns true if a reload was initiated; false when inside the cooldown window or unavailable.
 */
export function attemptChunkReload(now = Date.now()): boolean {
  if (typeof window === 'undefined' || typeof window.location?.reload !== 'function') return false
  try {
    const prev = Number(window.sessionStorage?.getItem(CHUNK_RELOAD_KEY) || '0')
    if (Number.isFinite(prev) && now - prev < CHUNK_RELOAD_COOLDOWN_MS) return false
    window.sessionStorage?.setItem(CHUNK_RELOAD_KEY, String(now))
  } catch {
    // sessionStorage unavailable; still allow reload once
  }
  window.location.reload()
  return true
}

/**
 * React.lazy whose chunk can load before the first render. React 18 reads a thenable that resolves
 * synchronously inside `then` as already resolved, so a view whose chunk preloaded mounts in the same render
 * as the click that opened it, with no Suspense fallback at all. Without a preload it behaves like lazy().
 * If a dynamic chunk fails because the bundle hashes changed on disk, retries once and then triggers a clean
 * guarded page reload instead of crashing into the error boundary.
 */
export function preloadableLazy<T extends AnyComponent>(load: () => Promise<{ default: T }>): PreloadableView<T> {
  let loaded: { default: T } | null = null
  let pending: Promise<{ default: T }> | null = null
  const start = (allowReload: boolean): Promise<{ default: T }> => {
    pending ??= load()
      .catch((firstErr: unknown) => {
        if (!isChunkLoadError(firstErr)) throw firstErr
        return load()
      })
      .then(
        (module) => {
          loaded = module
          return module
        },
        (error: unknown) => {
          pending = null // a failed chunk can be retried by the next intent or render
          if (allowReload && isChunkLoadError(error) && attemptChunkReload()) {
            return new Promise<{ default: T }>(() => {})
          }
          throw error
        }
      )
    return pending
  }
  const Component = lazy(() => {
    const ready = loaded
    if (!ready) return start(true)
    return { then: (resolve: (module: { default: T }) => void) => resolve(ready) } as unknown as Promise<{ default: T }>
  })
  return {
    Component,
    preload: () =>
      start(false).then(
        () => undefined,
        () => undefined
      )
  }
}
