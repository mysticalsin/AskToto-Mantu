/**
 * failover-line.ts — the one sentence the failover chip shows, and the `reason` encoding that carries a
 * usage-limit park from main to the renderer. Both sides live here so the soft contract stays in one file.
 */

const LIMIT_PREFIX = 'limit:'
const MODEL_PREFIX = 'model:'
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** Chip reason for a provider parked on its usage limit until `until` (epoch ms). */
export function limitReason(until: number): string {
  return `${LIMIT_PREFIX}${until}`
}

/** Chip reason for a refused model: `from` and `to` are then model ids of the named provider. */
export function modelReason(providerLabel: string): string {
  return `${MODEL_PREFIX}${providerLabel}`
}

/** "5:33 PM" when the reset is later today, else "Dec 14". Built by hand: locale formatters vary by runtime. */
function untilPhrase(until: number, now: number): string {
  const d = new Date(until)
  if (d.toDateString() !== new Date(now).toDateString()) return `${MONTHS[d.getMonth()]} ${d.getDate()}`
  const minutes = String(d.getMinutes()).padStart(2, '0')
  return `${d.getHours() % 12 || 12}:${minutes} ${d.getHours() < 12 ? 'AM' : 'PM'}`
}

export function failoverLine(fromLabel: string, toLabel: string, reason: string, now = Date.now()): string {
  if (reason.startsWith(MODEL_PREFIX)) {
    return `${reason.slice(MODEL_PREFIX.length)} did not accept ${fromLabel}, so ${toLabel} answered.`
  }
  const until = reason.startsWith(LIMIT_PREFIX) ? Number(reason.slice(LIMIT_PREFIX.length)) : NaN
  if (Number.isFinite(until)) {
    return `${fromLabel} usage limit reached; using ${toLabel} until ${untilPhrase(until, now)}.`
  }
  return `Switched from ${fromLabel} to ${toLabel}${reason === 'exhausted' ? ' (quota)' : ''}.`
}
