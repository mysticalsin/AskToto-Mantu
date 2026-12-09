import { lazy, type ComponentType, type LazyExoticComponent } from 'react'

// React.lazy's own constraint; each view's props stay typed through T.
type AnyComponent = ComponentType<any>

export interface PreloadableView<T extends AnyComponent> {
  Component: LazyExoticComponent<T>
  /** Starts loading the chunk; resolves once it can render without suspending. Never rejects. */
  preload: () => Promise<void>
}

/**
 * React.lazy whose chunk can load before the first render. React 18 reads a thenable that resolves
 * synchronously inside `then` as already resolved, so a view whose chunk preloaded mounts in the same render
 * as the click that opened it, with no Suspense fallback at all. Without a preload it behaves like lazy().
 */
export function preloadableLazy<T extends AnyComponent>(load: () => Promise<{ default: T }>): PreloadableView<T> {
  let loaded: { default: T } | null = null
  let pending: Promise<{ default: T }> | null = null
  const start = (): Promise<{ default: T }> => {
    pending ??= load().then(
      (module) => {
        loaded = module
        return module
      },
      (error: unknown) => {
        pending = null // a failed chunk can be retried by the next intent or render
        throw error
      }
    )
    return pending
  }
  const Component = lazy(() => {
    const ready = loaded
    if (!ready) return start()
    return { then: (resolve: (module: { default: T }) => void) => resolve(ready) } as unknown as Promise<{ default: T }>
  })
  return {
    Component,
    preload: () =>
      start().then(
        () => undefined,
        () => undefined
      )
  }
}
