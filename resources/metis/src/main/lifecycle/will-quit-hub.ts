type QuitApp = {
  on(event: 'will-quit', listener: () => void): unknown
}

const hubs = new WeakMap<object, Set<() => void>>()
let active: Set<() => void> | null = null

/**
 * One app `will-quit` listener fans out to every subsystem. Each feature used to call
 * `app.on('will-quit')` itself, and a normal launch already passed Node's default cap of 10.
 */
export function installWillQuitHub(app: QuitApp): void {
  let listeners = hubs.get(app)
  if (!listeners) {
    listeners = new Set()
    hubs.set(app, listeners)
    const owned = listeners
    app.on('will-quit', () => {
      for (const listener of [...owned]) {
        try {
          listener()
        } catch {
          /* one teardown must not skip the others */
        }
      }
    })
  }
  active = listeners
}

export function addWillQuitListener(listener: () => void): void {
  if (!active) throw new Error('will-quit hub is not installed')
  active.add(listener)
}
