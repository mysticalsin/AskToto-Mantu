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
import { z } from 'zod'
import type { createCoachAnalyzeFn } from '../features/live-coach/coach-call'
import type { BriefService } from '../features/live-coach/brief-service'
import type { CoachContextService } from '../features/live-coach/meeting-context-wiring'
import {
  CoachMeetingContextSchema,
  coachMeetingFileOk,
  type CoachMeetingContext
} from '@shared/live-coach/meeting-context'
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
  /** Cached account context for the meeting under way. Absent in tests that do not exercise it. */
  context?: CoachContextService
}

const UNAVAILABLE: CoachAnalyzeResult = { kind: 'unavailable' }
const BRIEF_UNAVAILABLE: BriefResult = { kind: 'unavailable' }
const CONTEXT_UNAVAILABLE: CoachMeetingContext = { kind: 'unavailable' }
const LinkSchema = z.object({ file: z.string().max(200), title: z.string().max(400).nullable() }).strict()
const NOT_IN_PROGRESS: BriefInProgressReply = { inProgress: false, plannedEndMs: null }
const UNSET: ConsentReply = { state: 'unset' }
const NOT_READY: CoachModelReadyReply = { ready: false }

interface DestroyableContents {
  once?(event: 'destroyed', listener: () => void): void
  removeListener?(event: 'destroyed', listener: () => void): void
  isDestroyed?(): boolean
}

function onSenderDestroyed(sender: DestroyableContents, listener: () => void): void {
  sender.once?.('destroyed', listener)
}

function offSenderDestroyed(sender: DestroyableContents, listener: () => void): void {
  try {
    sender.removeListener?.('destroyed', listener)
  } catch {
    // The sender can already be gone when the handler finishes.
  }
}

function senderDestroyed(sender: DestroyableContents): boolean {
  try {
    return sender.isDestroyed?.() === true
  } catch {
    return true
  }
}

/**
 * The renderer's seam to the live coach model check and its consent. Order: owner sender, sign-in, the organisation's
 * switch, a strict payload, then the person's consent for that meeting. Sign-in and the organisation switch are read
 * again after that consent read, and again when the check returns. A destroyed sender aborts its check and leaves the
 * in-flight map. Every refusal answers `unavailable`, so the coach falls back to nothing at all. One check runs per
 * sender: a new request aborts the one before it. Meeting text is never logged.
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
    const id = sender.sender.id
    const contents = sender.sender as DestroyableContents
    let controller: AbortController | null = null
    let gone = false
    const dropInFlight = (): void => {
      gone = true
      const current = inFlight.get(id)
      if (!current) return
      current.abort()
      inFlight.delete(id)
    }
    try {
      onSenderDestroyed(contents, dropInFlight)
      if (senderDestroyed(contents)) dropInFlight()
      if (gone || !deps.requireAuth() || !deps.coachingAllowed()) return UNAVAILABLE
      const parsed = CoachAnalyzeRequestSchema.safeParse(raw)
      if (!parsed.success) return UNAVAILABLE
      const consentState = await deps.consent.get(meetingKeyOf(parsed.data.meetingStartedAt))
      if (gone || senderDestroyed(contents) || !deps.requireAuth() || !deps.coachingAllowed()) return UNAVAILABLE
      if (!coachMayRun(consentState)) return UNAVAILABLE
      inFlight.get(id)?.abort()
      controller = new AbortController()
      inFlight.set(id, controller)
      if (gone || senderDestroyed(contents)) {
        dropInFlight()
        return UNAVAILABLE
      }
      try {
        const result = await deps.analyze(parsed.data, controller.signal)
        if (gone || senderDestroyed(contents) || !deps.requireAuth() || !deps.coachingAllowed()) return UNAVAILABLE
        return result
      } catch {
        if (gone || senderDestroyed(contents) || !deps.requireAuth() || !deps.coachingAllowed()) return UNAVAILABLE
        return { kind: 'failed' } satisfies CoachAnalyzeResult
      }
    } finally {
      offSenderDestroyed(contents, dropInFlight)
      if (controller && inFlight.get(id) === controller) inFlight.delete(id)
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
  const context = deps.context
  if (context) {
    deps.ipcMain.handle(LIVE_COACH_IPC.contextGet, async (event: IpcMainInvokeEvent) => {
      owner(event, 'live-coach.context-get')
      if (!deps.requireAuth() || !deps.coachingAllowed()) return CONTEXT_UNAVAILABLE
      try {
        const parsed = CoachMeetingContextSchema.safeParse(await context.get())
        return parsed.success ? parsed.data : CONTEXT_UNAVAILABLE
      } catch {
        return CONTEXT_UNAVAILABLE
      }
    })
    deps.ipcMain.handle(LIVE_COACH_IPC.contextLink, async (event: IpcMainInvokeEvent, raw: unknown) => {
      owner(event, 'live-coach.context-link')
      const parsed = LinkSchema.safeParse(raw)
      if (!deps.requireAuth() || !deps.coachingAllowed() || !parsed.success) return { ok: false }
      if (!coachMeetingFileOk(parsed.data.file)) return { ok: false }
      try {
        return { ok: await context.link({ file: parsed.data.file, title: parsed.data.title }) }
      } catch {
        return { ok: false }
      }
    })
    deps.ipcMain.handle(LIVE_COACH_IPC.contextPin, async (event: IpcMainInvokeEvent) => {
      owner(event, 'live-coach.context-pin')
      if (!deps.requireAuth() || !deps.coachingAllowed()) return { ok: false }
      try {
        context.pin()
        return { ok: true }
      } catch {
        return { ok: false }
      }
    })
  }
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
