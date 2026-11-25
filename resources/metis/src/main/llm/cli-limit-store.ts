/**
 * cli-limit-store.ts: remembers a capped CLI login across restarts. A zero-token session probe cannot see a spent
 * window, so without this a restart shows "Connected" with no limit until the next failed ask. The file holds only the
 * provider id, the reset time and the plain limit text (not secret), lives in userData, and is dropped once the reset
 * has passed or the park is lifted. Only the CLI logins are kept; API-key verdicts stay in memory.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { isCliProviderId } from '@shared/ask-routing'
import type { ProviderId } from '@shared/providers'
import { onProviderHealthChange, recordExhausted, unhealthyProviders } from './provider-health'

interface StoredLimit {
  provider: ProviderId
  until: number
  error: string
}

const MAX_FILE_BYTES = 16 * 1024

/** The limits worth keeping, read from the live record. */
export function currentCliLimits(now = Date.now()): StoredLimit[] {
  return unhealthyProviders(now)
    .filter((u) => u.reason === 'usage-cap' && isCliProviderId(u.provider))
    .map((u) => ({ provider: u.provider, until: u.until, error: u.error }))
}

export function readCliLimits(file: string, now = Date.now()): StoredLimit[] {
  try {
    const raw = readFileSync(file, 'utf8')
    if (raw.length > MAX_FILE_BYTES) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter(
      (r): r is StoredLimit =>
        typeof r === 'object' &&
        r !== null &&
        typeof r.provider === 'string' &&
        isCliProviderId(r.provider) &&
        typeof r.until === 'number' &&
        Number.isFinite(r.until) &&
        r.until > now
    )
  } catch {
    return []
  }
}

function writeCliLimits(file: string, rows: StoredLimit[]): void {
  try {
    mkdirSync(dirname(file), { recursive: true })
    const tmp = `${file}.tmp`
    writeFileSync(tmp, JSON.stringify(rows), { mode: 0o600 })
    renameSync(tmp, file)
  } catch {
    /* a missed write only means the limit is re-learned on the next ask */
  }
}

let attached: (() => void) | null = null

/** Load the saved limits into the live record, then keep the file in step with it. Safe to call once at start. */
export function restoreCliLimits(file: string, now = Date.now()): void {
  attached?.()
  for (const row of readCliLimits(file, now)) {
    recordExhausted(row.provider, 'usage-cap', { resetAt: row.until, message: row.error || 'Usage limit reached.' }, now)
  }
  attached = onProviderHealthChange(() => writeCliLimits(file, currentCliLimits()))
}
