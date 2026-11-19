import type { IpcMain } from 'electron'
import {
  registerLiveCoachQaIpc,
  type QaControls,
  type QaHarnessState,
  type QaLine,
  type ShareSignal
} from '../../ipc/live-coach-qa-ipc'
import type { AuthorizeSender } from '../../ipc/sender-auth'
import { installScreenShareReader, type QuietPolicyInput } from '../../quiet-policy'

const SHARE_READINGS: Record<'sharing' | 'none', QuietPolicyInput['screenShare']> = {
  sharing: { available: true, state: 'sharing' },
  none: { available: true, state: 'not-sharing' }
}

export { QA_CHANNELS } from '../../ipc/live-coach-qa-ipc'
export type { QaHarnessState, QaLine, ShareSignal }

export interface QaHarness extends QaControls {
  /** Registers the `live-coach-qa:*` channels. */
  register(deps: { ipcMain: Pick<IpcMain, 'handle'>; authorizeSender: AuthorizeSender; requireAuth(): boolean }): void
}

/**
 * QA only. Loaded by dynamic import in an unpackaged build started with the harness flag, never otherwise. Lines are
 * data: nothing here is logged, and a seeded fixture is kept in memory only, so no profile on disk can be touched.
 */
export function createQaHarness(): QaHarness {
  let lines: readonly QaLine[] = []
  let seeded = false
  let share: ShareSignal = 'unknown'
  const harness: QaHarness = {
    feedTranscript(next) {
      lines = next.map((l) => ({ speaker: l.speaker, text: l.text, t: l.t }))
    },
    seedBrain() {
      seeded = true
    },
    setShareSignal(signal) {
      share = signal
      installScreenShareReader(signal === 'unknown' ? null : () => SHARE_READINGS[signal])
    },
    state: () => ({ lines, seeded, share }),
    register: (deps) => registerLiveCoachQaIpc({ ...deps, controls: harness })
  }
  return harness
}
