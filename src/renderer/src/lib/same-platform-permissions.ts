import type { PlatformPermissions } from '@shared/ipc'

function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable)
  if (!value || typeof value !== 'object') return value
  const out: Record<string, unknown> = {}
  for (const key of Object.keys(value as Record<string, unknown>).sort()) {
    const child = (value as Record<string, unknown>)[key]
    if (child !== undefined) out[key] = stable(child)
  }
  return out
}

/** True when a permission poll would not change any field the UI reads. Key order does not count. */
export function samePlatformPermissions(a: PlatformPermissions, b: PlatformPermissions): boolean {
  return JSON.stringify(stable(a)) === JSON.stringify(stable(b))
}

/** Keep the previous permissions when this reply is stale or identical, so a poll does not re-render. */
export function applyPermissionPoll(
  prev: PlatformPermissions | null,
  next: PlatformPermissions,
  ticket: number,
  current: number
): PlatformPermissions | null {
  if (!Number.isFinite(ticket) || ticket !== current) return prev
  if (prev && samePlatformPermissions(prev, next)) return prev
  return next
}
