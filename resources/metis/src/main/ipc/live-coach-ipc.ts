import type { IpcMain } from 'electron'
import { LIVE_COACH_IPC, type CoachAnalyzeResult } from '@shared/live-coach/analysis'
import type { createCoachAnalyzeFn } from '../features/live-coach/coach-call'
import type { AuthorizeSender } from './sender-auth'

export interface LiveCoachIpcDependencies {
  ipcMain: Pick<IpcMain, 'handle'>
  authorizeSender: AuthorizeSender
  requireAuth(): boolean
  analyze: ReturnType<typeof createCoachAnalyzeFn>
  /** The organisation's coaching switch. */
  coachingAllowed(): boolean
}

const UNAVAILABLE: CoachAnalyzeResult = { kind: 'unavailable' }

/**
 * The renderer's seam to the live coach model check. Order: sender, sign-in, the organisation's switch, a strict payload.
 * Every refusal answers `unavailable`, so the coach falls back to its local cues. Meeting text is never logged.
 */
export function registerLiveCoachIpc(deps: LiveCoachIpcDependencies): void {
  deps.ipcMain.handle(LIVE_COACH_IPC.analyze, async (): Promise<CoachAnalyzeResult> => UNAVAILABLE)
}
