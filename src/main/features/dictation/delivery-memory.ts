/**
 * Self-healing per-app delivery strategy memory (V7).
 *
 * Pure LRU cache (max 64 entries) keyed strictly by lowercased `(appId, host)` with zero text or URLs.
 * After 2 consecutive ignored direct AX/UIA writes, prefers paste to avoid the slow AX settle penalty on
 * web/Electron editors. After 20 skipped writes, probes direct AX once again so app fixes self-heal.
 */

export const DELIVERY_MEMORY_MAX_ENTRIES = 64
export const DELIVERY_IGNORED_THRESHOLD = 2
export const DELIVERY_PROBE_INTERVAL = 20

export interface DeliveryTargetKey {
  /** Bundle id on macOS or process name on Windows (lowercased internally). */
  readonly appId: string
  /** Optional lowercased hostname (never a full URL, path, or query). */
  readonly host?: string | null
}

export type DeliveryOutcome = 'ax_succeeded' | 'ax_ignored' | 'paste_succeeded' | 'paste_failed'

export interface DeliveryMemoryEntry {
  readonly consecutiveIgnoredWrites: number
  readonly skippedWritesSinceProbe: number
}

export interface DeliveryStrategyMemoryOptions {
  readonly maxEntries?: number
  readonly ignoredThreshold?: number
  readonly probeInterval?: number
}

export interface DeliveryStrategyMemory {
  shouldPreferPaste(key: DeliveryTargetKey): boolean
  recordOutcome(key: DeliveryTargetKey, outcome: DeliveryOutcome): void
  inspect(key: DeliveryTargetKey): DeliveryMemoryEntry | null
  size(): number
  clear(): void
}

function normalizeToken(raw: string | null | undefined): string {
  if (!raw) return ''
  const trimmed = raw.trim().toLowerCase()
  if (!trimmed) return ''
  // Strip any accidental scheme/path/query/fragment so only a bare identifier or host is stored.
  const withoutScheme = trimmed.replace(/^[a-z][a-z0-9+.-]*:\/\//, '')
  const bare = withoutScheme.split(/[/?#\s]/, 1)[0] ?? ''
  return bare.slice(0, 80)
}

export function deliveryMemoryKey(key: DeliveryTargetKey): string | null {
  const app = normalizeToken(key.appId)
  if (!app) return null
  const host = normalizeToken(key.host)
  return `${app}|${host}`
}

export function createDeliveryStrategyMemory(options: DeliveryStrategyMemoryOptions = {}): DeliveryStrategyMemory {
  const maxEntries = Math.max(1, Math.floor(options.maxEntries ?? DELIVERY_MEMORY_MAX_ENTRIES))
  const ignoredThreshold = Math.max(1, Math.floor(options.ignoredThreshold ?? DELIVERY_IGNORED_THRESHOLD))
  const probeInterval = Math.max(1, Math.floor(options.probeInterval ?? DELIVERY_PROBE_INTERVAL))

  const cache = new Map<string, DeliveryMemoryEntry>()

  const touch = (k: string, entry: DeliveryMemoryEntry): void => {
    cache.delete(k)
    cache.set(k, entry)
    while (cache.size > maxEntries) {
      const oldest = cache.keys().next().value
      if (oldest === undefined) break
      cache.delete(oldest)
    }
  }

  return {
    shouldPreferPaste(key: DeliveryTargetKey): boolean {
      const k = deliveryMemoryKey(key)
      if (!k) return false
      const entry = cache.get(k)
      if (!entry) return false
      touch(k, entry)
      if (entry.consecutiveIgnoredWrites < ignoredThreshold) return false
      return entry.skippedWritesSinceProbe < probeInterval
    },

    recordOutcome(key: DeliveryTargetKey, outcome: DeliveryOutcome): void {
      const k = deliveryMemoryKey(key)
      if (!k) return
      const existing = cache.get(k)
      if (outcome === 'ax_succeeded' || outcome === 'paste_failed') {
        cache.delete(k)
        return
      }
      if (outcome === 'ax_ignored') {
        const nextIgnored = Math.min(1_000, (existing?.consecutiveIgnoredWrites ?? 0) + 1)
        touch(k, {
          consecutiveIgnoredWrites: nextIgnored,
          skippedWritesSinceProbe: 0
        })
        return
      }
      // paste_succeeded: advance skip counter only while paste preference is active.
      if (existing && existing.consecutiveIgnoredWrites >= ignoredThreshold) {
        touch(k, {
          consecutiveIgnoredWrites: existing.consecutiveIgnoredWrites,
          skippedWritesSinceProbe: existing.skippedWritesSinceProbe + 1
        })
      }
    },

    inspect(key: DeliveryTargetKey): DeliveryMemoryEntry | null {
      const k = deliveryMemoryKey(key)
      if (!k) return null
      const entry = cache.get(k)
      return entry ? { ...entry } : null
    },

    size(): number {
      return cache.size
    },

    clear(): void {
      cache.clear()
    }
  }
}
