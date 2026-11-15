/**
 * failover-line.ts — the one sentence the failover chip shows, and the `reason` encoding that carries a
 * usage-limit park from main to the renderer. Both sides live here so the soft contract stays in one file.
 */

/** Chip reason for a provider parked on its usage limit until `until` (epoch ms). */
export function limitReason(until: number): string {
  return `limit:${until}`
}

export function failoverLine(fromLabel: string, toLabel: string, reason: string, _now = Date.now()): string {
  return `Switched from ${fromLabel} to ${toLabel}${reason === 'exhausted' ? ' (quota)' : ''}.`
}
