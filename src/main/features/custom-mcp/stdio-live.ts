/**
 * Live stdio children (CAP-30 F5). Every spawned server is tracked until its process tree has been signalled; on app
 * `will-quit` whatever is still tracked is killed, so quitting Métis (or a transport that never closed) cannot leave a
 * server or its descendants running. The spawn and kill primitives are injected.
 */
import type { StdioChild, StdioSpawn } from './stdio-transport'

export interface StdioSupervisorDeps {
  readonly spawn: StdioSpawn
  /** The graceful tree kill the transport uses on close. */
  readonly killTree: (child: StdioChild) => void
  /** The immediate hard tree kill used by the quit sweep. */
  readonly killNow: (child: StdioChild) => void
  /** Registers the listener on the app's `will-quit`. */
  readonly onWillQuit: (listener: () => void) => void
}

export function createStdioSupervisor(deps: StdioSupervisorDeps) {
  const live = new Set<StdioChild>()

  const sweep = (): void => {
    const children = [...live]
    live.clear()
    for (const child of children) {
      try {
        deps.killNow(child)
      } catch {
        /* best effort: keep sweeping */
      }
    }
  }
  deps.onWillQuit(sweep)

  return {
    spawn: ((command, args, options) => {
      const child = deps.spawn(command, args, options)
      live.add(child)
      return child
    }) as StdioSpawn,
    killTree: (child: StdioChild): void => {
      live.delete(child)
      deps.killTree(child)
    },
    sweep,
    liveCount: (): number => live.size
  }
}
