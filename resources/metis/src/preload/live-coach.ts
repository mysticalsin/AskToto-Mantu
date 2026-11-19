import type { IpcRenderer } from 'electron'
import {
  CoachAnalyzeResultSchema,
  CoachOrgStatusSchema,
  LIVE_COACH_IPC,
  type CoachAnalyzeRequest,
  type CoachAnalyzeResult
} from '../shared/live-coach/analysis'

/** Live coach bridge. Replies are re-validated here; anything unexpected is a failed check, and the coach stays on. */
export function createLiveCoachPreloadApi(ipc: Pick<IpcRenderer, 'invoke'>): {
  liveCoach: {
    analyze(request: CoachAnalyzeRequest): Promise<CoachAnalyzeResult>
    orgCoachingOff(): Promise<boolean>
    consentGet(meetingKey: string): Promise<'unset' | 'accepted' | 'refused'>
    consentSet(meetingKey: string, state: 'accepted' | 'refused'): Promise<'unset' | 'accepted' | 'refused'>
  }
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
      },
      async orgCoachingOff() {
        try {
          const parsed = CoachOrgStatusSchema.safeParse(await ipc.invoke(LIVE_COACH_IPC.orgStatus))
          return parsed.success && parsed.data.coachingOff
        } catch {
          return false
        }
      },
      consentGet: async () => 'unset',
      consentSet: async () => 'unset'
    }
  }
}
