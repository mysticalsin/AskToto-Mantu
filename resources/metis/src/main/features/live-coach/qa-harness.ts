import type { IpcMain } from 'electron'
import {
  registerLiveCoachQaIpc,
  type QaControls,
  type QaHarnessState,
  type QaLine,
  type ShareSignal
} from '../../ipc/live-coach-qa-ipc'
import type { AuthorizeSender } from '../../ipc/sender-auth'

export { QA_CHANNELS } from '../../ipc/live-coach-qa-ipc'
export type { QaHarnessState, QaLine, ShareSignal }

export interface QaHarness extends QaControls {
  register(deps: { ipcMain: Pick<IpcMain, 'handle'>; authorizeSender: AuthorizeSender; requireAuth(): boolean }): void
}

export function createQaHarness(): QaHarness {
  const harness: QaHarness = {
    feedTranscript() {},
    seedBrain() {},
    setShareSignal() {},
    state: () => ({ lines: [], seeded: false, share: 'unknown' }),
    register: (deps) => registerLiveCoachQaIpc({ ...deps, controls: harness })
  }
  return harness
}
