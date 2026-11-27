import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import {
  CoachAnalyzeRequestSchema,
  LIVE_COACH_IPC,
  type CoachAnalyzeResult,
  type CoachModelReadyReply,
  type CoachOrgStatus
} from '@shared/live-coach/analysis'
import {
  ConsentGetRequestSchema,
  ConsentSetRequestSchema,
  coachMayRun,
  meetingKeyOf,
  type ConsentReply,
  type ConsentState
} from '@shared/live-coach/consent'
import {
  BriefInProgressRequestSchema,
  BriefRequestSchema,
  type BriefInProgressReply,
  type BriefResult
} from '@shared/live-coach/brief'
import {
  COACH_SOURCES_IPC,
  CoachSourcesQueryRequestSchema,
  type CoachSourceStatus,
  type CoachSourceTip,
  type CoachSourcesQueryRequest
} from '@shared/live-coach/sources'
import type { createCoachAnalyzeFn } from '../features/live-coach/coach-call'
import type { BriefService } from '../features/live-coach/brief-service'
import type { AuthorizeSender, SenderEventLike } from './sender-auth'

export interface LiveCoachIpcDependencies {
  ipcMain: Pick<IpcMain, 'handle'>
  authorizeSender: AuthorizeSender
  requireAuth(): boolean
  analyze: ReturnType<typeof createCoachAnalyzeFn>
  /** Whether the coach's model check could be sent anywhere right now. */
  modelReady(): boolean
  /** The organisation's coaching switch. Unreadable policy counts as not allowed. */
  coachingAllowed(): boolean
  /** True only when the organisation's policy is readable and turns coaching off. */
  coachingOff(): boolean
  /** The person's decision for one meeting. An unreadable store answers `unset`. */
  consent: {
    get(meetingKey: string): Promise<ConsentState>
    set(meetingKey: string, state: 'accepted' | 'refused'): Promise<boolean>
  }
  /** The pre-call brief. It reads the brain and the calendar for the owner only, and answers `unavailable` otherwise. */
  brief: BriefService
  /**
   * The connections the coach may read from. Read-only: it lists them and asks the allowed ones for tips. Without it
   * the channels are not registered and the coach has no connections at all.
   */
  sources?: {
    list(): Promise<CoachSourceStatus[]>
    query(request: CoachSourcesQueryRequest): Promise<CoachSourceTip[]>
  }
}

const UNAVAILABLE: CoachAnalyzeResult = { kind: 'unavailable' }
const BRIEF_UNAVAILABLE: BriefResult = { kind: 'unavailable' }
const NOT_IN_PROGRESS: BriefInProgressReply = { inProgress: false, plannedEndMs: null }
const UNSET: ConsentReply = { state: 'unset' }
const NOT_READY: CoachModelReadyReply = { ready: false }

/**
 * The renderer's seam to the live coach model check and its consent. Order: owner sender, sign-in, the organisation's
 * switch, a strict payload, then the person's consent for that meeting. Every refusal answers `unavailable`, so the
 * coach falls back to nothing at all. One check runs per sender: a new request aborts the one before it. Meeting text
 * is never logged.
 */
export function registerLiveCoachIpc(deps: LiveCoachIpcDependencies): void {
  const inFlight = new Map<number, AbortController>()
  const owner = (event: IpcMainInvokeEvent, surface: string): SenderEventLike => {
    const sender = event as unknown as SenderEventLike
    deps.authorizeSender(sender, { surface, requireOwner: true, allowedFrames: 'main-window-top' })
    return sender
  }
  deps.ipcMain.handle(LIVE_COACH_IPC.analyze, async (event: IpcMainInvokeEvent, raw: unknown) => {
    const sender = owner(event, 'live-coach.analyze')
    if (!deps.requireAuth() || !deps.coachingAllowed()) return UNAVAILABLE
    const parsed = CoachAnalyzeRequestSchema.safeParse(raw)
    if (!parsed.success) return UNAVAILABLE
    if (!coachMayRun(await deps.consent.get(meetingKeyOf(parsed.data.meetingStartedAt)))) return UNAVAILABLE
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
  deps.ipcMain.handle(LIVE_COACH_IPC.consentGet, async (event: IpcMainInvokeEvent, raw: unknown) => {
    owner(event, 'live-coach.consent-get')
    const parsed = ConsentGetRequestSchema.safeParse(raw)
    if (!deps.requireAuth() || !parsed.success) return UNSET
    return { state: await deps.consent.get(parsed.data.meetingKey) } satisfies ConsentReply
  })
  for (const [channel, surface, run] of [
    [LIVE_COACH_IPC.briefGet, 'live-coach.brief-get', (k?: string) => deps.brief.get(k)],
    [LIVE_COACH_IPC.briefRefresh, 'live-coach.brief-refresh', (k?: string) => deps.brief.refresh(k)]
  ] as const) {
    deps.ipcMain.handle(channel, async (event: IpcMainInvokeEvent, raw: unknown) => {
      owner(event, surface)
      const parsed = BriefRequestSchema.safeParse(raw ?? {})
      if (!deps.requireAuth() || !parsed.success) return BRIEF_UNAVAILABLE
      return run(parsed.data.meetingKey).catch((): BriefResult => BRIEF_UNAVAILABLE)
    })
  }
  deps.ipcMain.handle(
    LIVE_COACH_IPC.briefInProgress,
    async (event: IpcMainInvokeEvent, raw: unknown): Promise<BriefInProgressReply> => {
      owner(event, 'live-coach.brief-in-progress')
      const parsed = BriefInProgressRequestSchema.safeParse(raw)
      if (!deps.requireAuth() || !parsed.success) return NOT_IN_PROGRESS
      const key = parsed.data.meetingKey
      const info = deps.brief.inProgressInfo
      if (info) return info(key).catch(() => NOT_IN_PROGRESS)
      return { inProgress: await deps.brief.inProgress(key).catch(() => false), plannedEndMs: null }
    }
  )
  deps.ipcMain.handle(LIVE_COACH_IPC.consentSet, async (event: IpcMainInvokeEvent, raw: unknown) => {
    owner(event, 'live-coach.consent-set')
    const parsed = ConsentSetRequestSchema.safeParse(raw)
    if (!deps.requireAuth() || !deps.coachingAllowed() || !parsed.success) return UNSET
    const { meetingKey, state } = parsed.data
    if (!(await deps.consent.set(meetingKey, state))) return UNSET
    return { state: await deps.consent.get(meetingKey) } satisfies ConsentReply
  })
  deps.ipcMain.handle(LIVE_COACH_IPC.modelReady, async (event: IpcMainInvokeEvent): Promise<CoachModelReadyReply> => {
    owner(event, 'live-coach.model-ready')
    if (!deps.requireAuth() || !deps.coachingAllowed()) return NOT_READY
    try {
      return { ready: deps.modelReady() }
    } catch {
      return NOT_READY
    }
  })
  const sources = deps.sources
  if (!sources) return
  deps.ipcMain.handle(COACH_SOURCES_IPC.list, async (event: IpcMainInvokeEvent) => {
    owner(event, 'live-coach.sources-list')
    if (!deps.requireAuth()) return { sources: [] }
    return { sources: await sources.list().catch((): CoachSourceStatus[] => []) }
  })
  // Same order as every coach call: owner sender, sign-in, the organisation's switch, a strict payload, then the
  // person's recorded yes for that meeting. Anything else asks no connection at all.
  deps.ipcMain.handle(COACH_SOURCES_IPC.query, async (event: IpcMainInvokeEvent, raw: unknown) => {
    owner(event, 'live-coach.sources-query')
    const none = { tips: [] as CoachSourceTip[] }
    if (!deps.requireAuth() || !deps.coachingAllowed()) return none
    const parsed = CoachSourcesQueryRequestSchema.safeParse(raw)
    if (!parsed.success) return none
    if (!coachMayRun(await deps.consent.get(meetingKeyOf(parsed.data.meetingStartedAt)))) return none
    return { tips: await sources.query(parsed.data).catch((): CoachSourceTip[] => []) }
  })
}
