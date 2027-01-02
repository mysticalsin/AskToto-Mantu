/** Ends a speech helper for certain: ask, then force, then stop waiting. A helper never holds up the next one. */
import { mainLog } from './logger'

/** How long a helper has to end by itself before it is forced. */
export const HELPER_EXIT_GRACE_MS = 2_000
/** How long the forced end has to be reported. Together with the grace period: 5 s. */
export const HELPER_FORCED_WAIT_MS = 3_000

export interface EndableHelper {
  readonly pid?: number
  kill(): boolean
  once(event: 'spawn', listener: () => void): unknown
}

/** True only when the OS confirms no process has this pid (ESRCH); an unknown pid or a permission
 *  error is not proof. */
function processGone(pid: number | undefined): boolean {
  if (typeof pid !== 'number') return false
  try {
    process.kill(pid, 0)
    return false
  } catch (error) {
    return (error as NodeJS.ErrnoException)?.code === 'ESRCH'
  }
}

/**
 * Ends `child`. The caller calls the returned function when the exit event arrives. Without one,
 * `unreported` runs after 5 s: `gone` is true when the OS says the process no longer exists, false
 * when it has to be left behind.
 */
export function endHelper(child: EndableHelper, name: string, unreported: (gone: boolean) => void): () => void {
  const ask = (): void => {
    try {
      child.kill()
    } catch (error) {
      mainLog.warn(`[${name}] helper termination request failed:`, error instanceof Error ? error.message : error)
    }
  }
  // A helper that is still starting cannot be ended yet, and would otherwise run for ever.
  if (child.pid === undefined) child.once('spawn', ask)
  ask()
  let timer: NodeJS.Timeout = setTimeout(() => {
    const pid = child.pid
    if (typeof pid === 'number') {
      mainLog.warn(`[${name}] helper did not end when asked; forcing it`)
      try {
        // SIGKILL cannot be ignored. On Windows this is TerminateProcess.
        process.kill(pid, 'SIGKILL')
      } catch (error) {
        mainLog.warn(`[${name}] forced end failed:`, error instanceof Error ? error.message : error)
      }
    }
    timer = setTimeout(() => {
      const gone = processGone(child.pid)
      if (!gone) mainLog.error(`[${name}] could not confirm that the helper exited; it is left behind`)
      unreported(gone)
    }, HELPER_FORCED_WAIT_MS)
  }, HELPER_EXIT_GRACE_MS)
  return () => clearTimeout(timer)
}
