/**
 * One Electron listener per quit event.
 *
 * Feature modules used to call `app.on('will-quit')` / `app.on('before-quit')` themselves. A normal
 * boot already passed EventEmitter's default of 10 `will-quit` listeners (MaxListenersExceededWarning),
 * and a second init — updater, the auth timer, another window — stacked another copy. Subscribers
 * register here instead: the app object gets a single listener, the same function is added once, and
 * unsubscribe removes it. When the last subscriber leaves, that app listener is removed too.
 */

export interface BeforeQuitEvent {
  defaultPrevented: boolean
  preventDefault(): void
}

export interface QuitListenerTarget {
  on(event: 'before-quit', listener: (event: BeforeQuitEvent) => void): unknown
  on(event: 'will-quit', listener: () => void): unknown
  removeListener?(event: 'before-quit', listener: (event: BeforeQuitEvent) => void): unknown
  removeListener?(event: 'will-quit', listener: () => void): unknown
}

type WillListener = () => void
type BeforeListener = (event: BeforeQuitEvent) => void

interface WillHub {
  listeners: Set<WillListener>
  once: Set<WillListener>
  installed: boolean
  dispatch: WillListener
}

interface BeforeHub {
  listeners: Set<BeforeListener>
  once: Set<BeforeListener>
  installed: boolean
  dispatch: BeforeListener
}

interface Hub {
  will: WillHub
  before: BeforeHub
}

const hubs = new WeakMap<object, Hub>()

function detachWill(app: QuitListenerTarget, will: WillHub): void {
  if (!will.installed) return
  will.installed = false
  app.removeListener?.('will-quit', will.dispatch)
}

function detachBefore(app: QuitListenerTarget, before: BeforeHub): void {
  if (!before.installed) return
  before.installed = false
  app.removeListener?.('before-quit', before.dispatch)
}

function hubFor(app: QuitListenerTarget): Hub {
  const existing = hubs.get(app)
  if (existing) return existing
  const willListeners = new Set<WillListener>()
  const willOnce = new Set<WillListener>()
  const beforeListeners = new Set<BeforeListener>()
  const beforeOnce = new Set<BeforeListener>()
  const will: WillHub = {
    listeners: willListeners,
    once: willOnce,
    installed: false,
    dispatch: () => {
      for (const listener of [...willListeners]) {
        if (!willListeners.has(listener)) continue
        if (willOnce.has(listener)) {
          willOnce.delete(listener)
          willListeners.delete(listener)
        }
        listener()
      }
      if (willListeners.size === 0) detachWill(app, will)
    }
  }
  const before: BeforeHub = {
    listeners: beforeListeners,
    once: beforeOnce,
    installed: false,
    dispatch: (event) => {
      for (const listener of [...beforeListeners]) {
        if (!beforeListeners.has(listener)) continue
        if (beforeOnce.has(listener)) {
          beforeOnce.delete(listener)
          beforeListeners.delete(listener)
        }
        listener(event)
      }
      if (beforeListeners.size === 0) detachBefore(app, before)
    }
  }
  const created: Hub = { will, before }
  hubs.set(app, created)
  return created
}

/** Register `listener` for `will-quit` once. Returns unsubscribe (removeListener on teardown). */
export function subscribeWillQuit(
  app: QuitListenerTarget,
  listener: WillListener,
  options?: { once?: boolean }
): () => void {
  const { will } = hubFor(app)
  if (!will.listeners.has(listener)) {
    will.listeners.add(listener)
    if (!will.installed) {
      app.on('will-quit', will.dispatch)
      will.installed = true
    }
  }
  if (options?.once) will.once.add(listener)
  return () => {
    will.listeners.delete(listener)
    will.once.delete(listener)
    if (will.listeners.size === 0) detachWill(app, will)
  }
}

/** Register `listener` for `before-quit` once. Returns unsubscribe (removeListener on teardown). */
export function subscribeBeforeQuit(app: QuitListenerTarget, listener: BeforeListener): () => void {
  const { before } = hubFor(app)
  if (!before.listeners.has(listener)) {
    before.listeners.add(listener)
    if (!before.installed) {
      app.on('before-quit', before.dispatch)
      before.installed = true
    }
  }
  return () => {
    before.listeners.delete(listener)
    before.once.delete(listener)
    if (before.listeners.size === 0) detachBefore(app, before)
  }
}
