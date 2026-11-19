import type { IpcMain } from 'electron'
import type { QaBrainFixture } from '@shared/live-coach/qa'
import type { CalendarEventWithSensitivity } from '../../calendar'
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
  /**
   * Registers the `live-coach-qa:*` channels. `seedBrain` writes into the brain store of the profile the app was
   * launched with; the caller supplies it, so this module holds no store of its own.
   */
  register(deps: {
    ipcMain: Pick<IpcMain, 'handle'>
    authorizeSender: AuthorizeSender
    requireAuth(): boolean
    seedBrain?(fixture: QaBrainFixture): Promise<boolean>
  }): void
  /**
   * The calendar the harness stands in with once a brain fixture was written; null before that. The meeting is fixed
   * when the fixture is written, so it stays the same meeting however often the calendar is read.
   */
  calendar(): CalendarEventWithSensitivity[] | null
}

/**
 * QA only. Loaded by dynamic import in an unpackaged build started with the harness flag, never otherwise. Lines are
 * data: nothing here is logged and the harness keeps its own state in memory only. Brain seeding goes through the
 * `seedBrain` the caller passes at register time, into the profile the app was launched with.
 */
export function createQaHarness(): QaHarness {
  let lines: readonly QaLine[] = []
  let share: ShareSignal = 'unknown'
  const harness: QaHarness = {
    feedTranscript(next) {
      lines = next.map((l) => ({ speaker: l.speaker, text: l.text, t: l.t }))
    },
    setShareSignal(signal) {
      share = signal
      installScreenShareReader(signal === 'unknown' ? null : () => SHARE_READINGS[signal])
    },
    seedBrain: async () => false,
    calendar: () => null,
    state: () => ({ lines, share }),
    register: ({ seedBrain: _seedBrain, ...deps }) => registerLiveCoachQaIpc({ ...deps, controls: harness })
  }
  return harness
}
