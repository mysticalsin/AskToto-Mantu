/**
 * cli-limit-store.ts: remembers a capped CLI login across restarts. A zero-token session probe cannot see a spent
 * window, so without this a restart shows "Connected" with no limit until the next failed ask. The file holds only the
 * provider id, the reset time and the plain limit text (not secret), lives in userData, and is dropped once the reset
 * has passed or the park is lifted. Only the CLI logins are kept; API-key verdicts stay in memory.
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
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

let pendingWrites: Promise<void> = Promise.resolve()

/** Resolves when every queued limit write has finished. Tests read the file after this. */
export function cliLimitsSettled(): Promise<void> {
  return pendingWrites
}

/** The limits worth keeping, read from the live record. */
export function currentCliLimits(now = Date.now()): StoredLimit[] {
  return unhealthyProviders(now)
    .filter((u) => u.reason === 'usage-cap' && isCliProviderId(u.provider))
    .map((u) => ({ provider: u.provider, until: u.until, error: u.error }))
}

export async function readCliLimits(file: string, now = Date.now()): Promise<StoredLimit[]> {
  try {
    const raw = await readFile(file, 'utf8')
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
  const snapshot = rows.map((row) => ({ ...row }))
  pendingWrites = pendingWrites.then(async () => {
    try {
      await mkdir(dirname(file), { recursive: true })
      const tmp = `${file}.tmp`
      await writeFile(tmp, JSON.stringify(snapshot), { mode: 0o600 })
      await rename(tmp, file)
    } catch {
      /* a missed write only means the limit is re-learned on the next ask */
    }
  })
}

let attached: (() => void) | null = null

/**
 * Hear every later verdict, for any provider, from the start: `onChange` is told of each. The returned call loads the
 * saved limits, which can wait. Until it has, the file is not written: a limit hit meanwhile must not erase them.
 */
export function watchCliLimits(file: string, onChange?: () => void): (now?: number) => Promise<void> {
  attached?.()
  let restored = false
  attached = onProviderHealthChange(() => {
    if (restored) writeCliLimits(file, currentCliLimits())
    onChange?.()
  })
  return async (now = Date.now()) => {
    const saved = await readCliLimits(file, now)
    // The saved limit wins over a verdict given since the start: it holds the reset a failed ask stated, while the
    // start's session check can only estimate one.
    for (const row of saved) {
      recordExhausted(
        row.provider,
        'usage-cap',
        { resetAt: row.until, message: row.error || 'Usage limit reached.' },
        now
      )
    }
    restored = true
    // What was heard while the file was not written yet.
    if (unhealthyProviders(now).length > 0) writeCliLimits(file, currentCliLimits(now))
  }
}

/** Both at once. */
export function restoreCliLimits(file: string, now = Date.now(), onChange?: () => void): Promise<void> {
  return watchCliLimits(file, onChange)(now)
}
