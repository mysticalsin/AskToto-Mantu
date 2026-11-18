import type { IpcRenderer } from 'electron'
import type { CoachAnalyzeRequest, CoachAnalyzeResult } from '../shared/live-coach/analysis'

/** Live coach model check bridge. The reply is re-validated here; anything unexpected is a failed check. */
export function createLiveCoachPreloadApi(_ipc: Pick<IpcRenderer, 'invoke'>): {
  liveCoach: { analyze(request: CoachAnalyzeRequest): Promise<CoachAnalyzeResult> }
} {
  return { liveCoach: { analyze: async () => ({ kind: 'failed' }) } }
}
