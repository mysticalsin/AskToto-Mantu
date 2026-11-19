import type { IpcRenderer } from 'electron'
import {
  CoachAnalyzeResultSchema,
  CoachOrgStatusSchema,
  LIVE_COACH_IPC,
  type CoachAnalyzeRequest,
  type CoachAnalyzeResult
} from '../shared/live-coach/analysis'
import { ConsentReplySchema, type ConsentState } from '../shared/live-coach/consent'
import type { QaEvent, QaLine, ShareSignal } from '../shared/live-coach/qa'

/** Dev QA bridge: puts the page into a harness meeting and feeds it. It exists only when main answered the probe. */
export interface LiveCoachQaApi {
  start(): void
  stop(): void
  feed(lines: readonly QaLine[]): Promise<{ ok: boolean }>
  share(signal: ShareSignal): Promise<{ ok: boolean }>
  state(): Promise<unknown>
}

/** Not wired yet. */
export function createLiveCoachQaApi(
  _ipc: Pick<IpcRenderer, 'invoke'>,
  _post: (event: QaEvent) => void
): LiveCoachQaApi {
  return {
    start: () => {},
    stop: () => {},
    feed: async () => ({ ok: false }),
    share: async () => ({ ok: false }),
    state: async () => undefined
  }
}

/** Not wired yet. */
export async function exposeLiveCoachQa(
  _ipc: Pick<IpcRenderer, 'invoke'>,
  _expose: (api: LiveCoachQaApi) => void,
  _post: (event: QaEvent) => void,
  _wait?: (ms: number) => Promise<void>
): Promise<void> {}

/** Live coach bridge. Replies are re-validated here; anything unexpected is a failed check, and the coach stays off. */
export function createLiveCoachPreloadApi(ipc: Pick<IpcRenderer, 'invoke'>): {
  liveCoach: {
    analyze(request: CoachAnalyzeRequest): Promise<CoachAnalyzeResult>
    orgCoachingOff(): Promise<boolean>
    consentGet(meetingKey: string): Promise<ConsentState>
    consentSet(meetingKey: string, state: 'accepted' | 'refused'): Promise<ConsentState>
  }
} {
  /** An unreadable or malformed reply is `unset`: no answer never counts as a yes. */
  const consentReply = async (channel: string, request: unknown): Promise<ConsentState> => {
    try {
      const parsed = ConsentReplySchema.safeParse(await ipc.invoke(channel, request))
      return parsed.success ? parsed.data.state : 'unset'
    } catch {
      return 'unset'
    }
  }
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
      consentGet: (meetingKey) => consentReply(LIVE_COACH_IPC.consentGet, { meetingKey }),
      consentSet: (meetingKey, state) => consentReply(LIVE_COACH_IPC.consentSet, { meetingKey, state })
    }
  }
}
