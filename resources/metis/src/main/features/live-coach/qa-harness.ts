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
import { acmeCalendar, northwindCalendar } from './qa-brain-seed'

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
  /** True while the harness has lines fed: a call is going, so main builds no brief. */
  callLive(): boolean
}

/**
 * QA only. Created in an unpackaged build started with the harness flag, never otherwise. Lines are
 * data: nothing here is logged and the harness keeps its own state in memory only. Brain seeding goes through the
 * `seedBrain` the caller passes at register time, into the profile the app was launched with.
 */
export function createQaHarness(): QaHarness {
  let lines: readonly QaLine[] = []
  let share: ShareSignal = 'unknown'
  let seededAtMs: number | null = null
  let fixtureName: QaBrainFixture | null = null
  let seeder: ((fixture: QaBrainFixture) => Promise<boolean>) | undefined
  const harness: QaHarness = {
    feedTranscript(next) {
      lines = next.map((l) => ({ speaker: l.speaker, text: l.text, t: l.t }))
    },
    setShareSignal(signal) {
      share = signal
      installScreenShareReader(signal === 'unknown' ? null : () => SHARE_READINGS[signal])
    },
    async seedBrain(fixture) {
      const ok = (await seeder?.(fixture)) === true
      if (ok) {
        fixtureName ??= fixture
        seededAtMs ??= Date.now()
      }
      return ok
    },
    calendar: () => {
      if (seededAtMs === null || fixtureName === null) return null
      return fixtureName === 'northwind-example' ? northwindCalendar(seededAtMs) : acmeCalendar(seededAtMs)
    },
    callLive: () => lines.length > 0,
    state: () => ({ lines, share }),
    register: ({ seedBrain, ...deps }) => {
      seeder = seedBrain
      registerLiveCoachQaIpc({ ...deps, controls: harness })
    }
  }
  return harness
}
