import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import {
  CoachAnalyzeRequestSchema,
  LIVE_COACH_IPC,
  type CoachAnalyzeResult,
  type CoachOrgStatus
} from '@shared/live-coach/analysis'
import type { createCoachAnalyzeFn } from '../features/live-coach/coach-call'
import type { AuthorizeSender, SenderEventLike } from './sender-auth'

export interface LiveCoachIpcDependencies {
  ipcMain: Pick<IpcMain, 'handle'>
  authorizeSender: AuthorizeSender
  requireAuth(): boolean
  analyze: ReturnType<typeof createCoachAnalyzeFn>
  /** The organisation's coaching switch. Unreadable policy counts as not allowed. */
  coachingAllowed(): boolean
  /** True only when the organisation's policy is readable and turns coaching off. */
  coachingOff(): boolean
  consent: unknown
}

const UNAVAILABLE: CoachAnalyzeResult = { kind: 'unavailable' }

/**
 * The renderer's seam to the live coach model check. Order: sender, sign-in, the organisation's switch, a strict payload.
 * Every refusal answers `unavailable`, so the coach falls back to its local cues. One check runs per sender: a new
 * request aborts the one before it. Meeting text is never logged.
 */
export function registerLiveCoachIpc(deps: LiveCoachIpcDependencies): void {
  const inFlight = new Map<number, AbortController>()
  deps.ipcMain.handle(LIVE_COACH_IPC.analyze, async (event: IpcMainInvokeEvent, raw: unknown) => {
    const sender = event as unknown as SenderEventLike
    deps.authorizeSender(sender, {
      surface: 'live-coach.analyze',
      requireOwner: false,
      allowedFrames: 'main-window-top'
    })
    if (!deps.requireAuth() || !deps.coachingAllowed()) return UNAVAILABLE
    const parsed = CoachAnalyzeRequestSchema.safeParse(raw)
    if (!parsed.success) return UNAVAILABLE
    const id = sender.sender.id
    inFlight.get(id)?.abort()
    const controller = new AbortController()
    inFlight.set(id, controller)
    try {
      return await deps.analyze(parsed.data, controller.signal)
    } catch {
      return { kind: 'failed' } satisfies CoachAnalyzeResult
    } finally {
      if (inFlight.get(id) === controller) inFlight.delete(id)
    }
  })
  deps.ipcMain.handle(LIVE_COACH_IPC.orgStatus, async (event: IpcMainInvokeEvent): Promise<CoachOrgStatus> => {
    deps.authorizeSender(event as unknown as SenderEventLike, {
      surface: 'live-coach.org-status',
      requireOwner: false,
      allowedFrames: 'main-window-top'
    })
    return { coachingOff: deps.coachingOff() }
  })
  deps.ipcMain.handle(LIVE_COACH_IPC.consentGet, async () => ({ state: 'unset' }))
  deps.ipcMain.handle(LIVE_COACH_IPC.consentSet, async () => ({ state: 'unset' }))
}
