import { auditLog } from './logger'
import { sweepExpiredMeetings } from './recall'

let queue: Promise<void> = Promise.resolve()

/**
 * One retention sweep, after any that is already running. Never rejects. `days` is read when the sweep starts.
 * Each delete takes its meeting out of the brain, so nothing is read again. The sweep itself asks for the full
 * read when a removal could not finish.
 */
export function sweepPastRetention(days: () => number, sweep = sweepExpiredMeetings): Promise<void> {
  queue = queue
    .then(() => sweep(days()))
    .then((r) => {
      if (r.deleted > 0) auditLog('transcript.deleted', { bulk: true, expired: true, deleted: r.deleted })
    })
    .catch(() => {
      /* best-effort: never block startup, the interval or a settings change */
    })
  return queue
}
