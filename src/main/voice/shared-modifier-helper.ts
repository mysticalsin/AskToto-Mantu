import { parseModifierLine } from '@shared/voice/modifier-mask'
import type { LineHelperHandle, LineHelperHandlers, LineHelperSpec } from '../infra/process/line-helper-host'

type SpawnLineHelperFn = (spec: LineHelperSpec, handlers: LineHelperHandlers) => LineHelperHandle

interface SharedEntry {
  child: LineHelperHandle
  subscribers: Set<LineHelperHandlers>
  receivedLive: WeakSet<LineHelperHandlers>
  lastValidLine: string | null
  closed: boolean
}

function specKey(spec: LineHelperSpec): string {
  return `${spec.command}\0${spec.args.join('\0')}`
}

/**
 * Reference-counted multiplexer for identical read-only line helpers (such as `watch-modifiers`,
 * shared by both voice-actions and dictation wirings). Spawns one underlying child per distinct
 * command/args spec, isolates subscriber callback failures so one throwing consumer can never drop
 * key events or exit notifications for another, replays the latest valid line to late joiners so
 * their startup check settles at once, and kills the child only when the last subscriber stops.
 */
export function createSharedLineHelperSpawner(spawnUnderlying: SpawnLineHelperFn): SpawnLineHelperFn {
  const active = new Map<string, SharedEntry>()

  return (spec, handlers) => {
    const key = specKey(spec)
    let entry = active.get(key)
    let lateJoiner = false

    if (!entry) {
      const subscribers = new Set<LineHelperHandlers>([handlers])
      const created: SharedEntry = {
        child: { kill: () => undefined },
        subscribers,
        receivedLive: new WeakSet<LineHelperHandlers>(),
        lastValidLine: null,
        closed: false
      }
      active.set(key, created)
      try {
        created.child = spawnUnderlying(spec, {
          onLine: (line) => {
            if (created.closed) return
            if (parseModifierLine(line)) created.lastValidLine = line
            for (const sub of [...created.subscribers]) {
              if (!created.subscribers.has(sub)) continue
              created.receivedLive.add(sub)
              try {
                sub.onLine(line)
              } catch {
                /* isolate subscriber failure so sibling watchers still receive every key transition */
              }
            }
          },
          onExit: (info) => {
            if (created.closed) return
            created.closed = true
            if (active.get(key) === created) active.delete(key)
            const subs = [...created.subscribers]
            created.subscribers.clear()
            for (const sub of subs) {
              try {
                sub.onExit(info)
              } catch {
                /* isolate subscriber failure so sibling watchers still revoke open turns and restart */
              }
            }
          }
        })
      } catch (error) {
        created.closed = true
        if (active.get(key) === created) active.delete(key)
        throw error
      }
      entry = created
    } else {
      entry.subscribers.add(handlers)
      lateJoiner = true
    }

    const current = entry
    if (lateJoiner && current.lastValidLine !== null) {
      const replayed = current.lastValidLine
      queueMicrotask(() => {
        if (current.closed || !current.subscribers.has(handlers) || current.receivedLive.has(handlers)) return
        try {
          handlers.onLine(replayed)
        } catch {
          /* isolate replay failure */
        }
      })
    }

    return {
      kill: () => {
        if (!current.subscribers.delete(handlers)) return
        if (current.subscribers.size > 0 || current.closed) return
        current.closed = true
        if (active.get(key) === current) active.delete(key)
        current.child.kill()
      }
    }
  }
}
