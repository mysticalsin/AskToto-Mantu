/**
 * Main asks for 'quit-flush' when the app is quitting with a live meeting. The renderer saves the meeting,
 * then acknowledges so main quits at once instead of waiting out its ceiling. A full disk (ENOSPC) or a
 * permission failure (EACCES) does not acknowledge: the lines stay, and the quit is not reported as clean.
 * Any other failure still acknowledges. A failed save on those paths is already a draft, and holding quit
 * would not retry it.
 */
export type KeptFlushCode = 'ENOSPC' | 'EACCES'

export type QuitFlushReport = { ok: true } | { ok: false; kept: true; code: KeptFlushCode }

const KEPT_FLUSH_CODES: readonly KeptFlushCode[] = ['ENOSPC', 'EACCES']

function keptFlushCode(error: unknown): KeptFlushCode | null {
  if (typeof error !== 'object' || error === null || !('code' in error)) return null
  const code = (error as { code?: unknown }).code
  if (typeof code !== 'string') return null
  return KEPT_FLUSH_CODES.find((kept) => kept === code) ?? null
}

export async function runQuitFlush(flush: () => Promise<void>, acknowledge: () => void): Promise<QuitFlushReport> {
  try {
    await flush()
  } catch (error) {
    const code = keptFlushCode(error)
    if (code) {
      console.warn(`[quit-flush] flush failed with ${code}; lines kept and quit was not acknowledged`)
      return { ok: false, kept: true, code }
    }
  }
  acknowledge()
  return { ok: true }
}

/**
 * How long a quit waits for Stop's drain. The flush ceiling is 2000 ms. This cap is strictly under it so
 * the save starts when the drain ends and still finishes inside that ceiling, under the 3000 ms deadline.
 */
export const QUIT_DRAIN_CAP_MS = 1_000

/** Resolves when the stop drain settles, or at the cap if it never does. */
export function drainWithCap(stop: (onDrained: () => void) => void, capMs: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, capMs)
    stop(() => {
      clearTimeout(timer)
      resolve()
    })
  })
}
