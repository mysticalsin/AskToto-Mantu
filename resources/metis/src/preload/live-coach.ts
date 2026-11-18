import type { IpcRenderer } from 'electron'
import {
  CoachAnalyzeResultSchema,
  LIVE_COACH_IPC,
  type CoachAnalyzeRequest,
  type CoachAnalyzeResult
} from '../shared/live-coach/analysis'

/** Live coach model check bridge. The reply is re-validated here; anything unexpected is a failed check. */
export function createLiveCoachPreloadApi(ipc: Pick<IpcRenderer, 'invoke'>): {
  liveCoach: { analyze(request: CoachAnalyzeRequest): Promise<CoachAnalyzeResult> }
} {
  return {
    liveCoach: {
      async analyze(request) {
        try {
          const parsed = CoachAnalyzeResultSchema.safeParse(await ipc.invoke(LIVE_COACH_IPC.analyze, request))
          return parsed.success ? parsed.data : { kind: 'failed' }
        } catch {
          return { kind: 'failed' }
        }
      }
    }
  }
}
