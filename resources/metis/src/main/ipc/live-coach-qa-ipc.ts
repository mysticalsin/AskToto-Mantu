import type { IpcMain } from 'electron'
import type { AuthorizeSender } from './sender-auth'

export type ShareSignal = 'sharing' | 'none' | 'unknown'
export interface QaLine {
  speaker: 'you' | 'them'
  text: string
  t: number
}
export interface QaHarnessState {
  lines: readonly QaLine[]
  seeded: boolean
  share: ShareSignal
}
export interface QaControls {
  feedTranscript(lines: readonly QaLine[]): void
  seedBrain(fixture: Record<string, unknown>): void
  setShareSignal(signal: ShareSignal): void
  state(): QaHarnessState
}
export const QA_CHANNELS = {
  feed: 'live-coach-qa:feed',
  seed: 'live-coach-qa:seed',
  share: 'live-coach-qa:share',
  state: 'live-coach-qa:state'
} as const

export function registerLiveCoachQaIpc(deps: {
  ipcMain: Pick<IpcMain, 'handle'>
  authorizeSender: AuthorizeSender
  requireAuth(): boolean
  controls: QaControls
}): void {
  for (const channel of Object.values(QA_CHANNELS)) deps.ipcMain.handle(channel, async () => ({ ok: false }))
}
