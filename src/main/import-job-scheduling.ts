/** Decoder slot, resume point and signed-out recovery timers of the import queue. */
import type { ImportJob, ImportJobState } from './import-job-types'

/** The singleton decoder may be reaped once the job is no longer in the decode phase.
 *  Transcribing / saving / recapping must not keep the next file waiting. */
export function decoderSlotIsStale(state: ImportJobState | undefined): boolean {
  return state !== 'decoding'
}

/** VAD cursors count utterance windows, not decoder slabs. Both decoders must replay all PCM. */
export function decodeSkipThrough(job: Pick<ImportJob, 'pipeline' | 'cursor'>): number {
  return job.pipeline === 'vad-v1' || job.pipeline === 'vad-v2' ? 0 : job.cursor
}
export interface DecoderReadyWait {
  resolve: () => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
}
/** An older decoder-ready timer clears the slot only while that entry is still current. */
export function armDecoderReadyWait(slot: { current: DecoderReadyWait | null }): Promise<void> {
  return new Promise((resolve, reject) => {
    const entry: DecoderReadyWait = {
      resolve,
      reject,
      timer: setTimeout(() => {
        if (slot.current === entry) slot.current = null
        reject(new Error('Import decoder did not start.'))
      }, 15_000)
    }
    slot.current = entry
  })
}
export function catchFailDecoder(
  pending: Promise<unknown> | undefined,
  warn: (message: string, error: unknown) => void
): void {
  void pending?.catch((error: unknown) => warn('[import] failDecoder failed:', error))
}
type RecoveryTimer = ReturnType<typeof setTimeout>

export interface ImportRecoverySchedule {
  signedIn: () => boolean
  recover: () => Promise<unknown>
  timers: RecoveryTimer[]
  pending: { current: RecoveryTimer | null }
  warn: (message: string, error: unknown) => void
  delayMs: number
  /** Custom arm must call onFire, then re-enter, so quit still clears the one retry. */
  arm?: (delayMs: number, onFire: () => void) => RecoveryTimer
}
function armRecoveryTimer(delayMs: number, onFire: () => void, again: () => void): RecoveryTimer {
  return setTimeout(() => {
    onFire()
    again()
  }, delayMs)
}
/** One signed-out retry on the quit-cleared list. Sign-in recovers; a rejection is logged. */
export function scheduleImportRecovery(options: ImportRecoverySchedule): Promise<unknown> | undefined {
  const release = (timer: RecoveryTimer): void => {
    clearTimeout(timer)
    const at = options.timers.indexOf(timer)
    if (at >= 0) options.timers.splice(at, 1)
    if (options.pending.current === timer) options.pending.current = null
  }
  const waiting = options.pending.current
  if (!options.signedIn()) {
    if (waiting && options.timers.includes(waiting)) return undefined
    if (waiting) release(waiting)
    const held: { timer: RecoveryTimer | null } = { timer: null }
    const onFire = (): void => {
      if (held.timer) release(held.timer)
    }
    const timer = options.arm
      ? options.arm(options.delayMs, onFire)
      : armRecoveryTimer(options.delayMs, onFire, () => void scheduleImportRecovery(options))
    held.timer = timer
    options.pending.current = timer
    options.timers.push(timer)
    return undefined
  }
  if (waiting) release(waiting)
  return Promise.resolve(options.recover()).catch((error: unknown) => {
    options.warn('[import-jobs] recovery failed:', error)
    return undefined
  })
}
