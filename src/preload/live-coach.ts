import type { IpcRenderer } from 'electron'
import {
  CoachAnalyzeResultSchema,
  CoachModelReadyReplySchema,
  CoachOrgStatusSchema,
  LIVE_COACH_IPC,
  type CoachAnalyzeRequest,
  type CoachAnalyzeResult
} from '../shared/live-coach/analysis'
import {
  BRIEF_DUE_EVENT,
  BriefInProgressReplySchema,
  BriefResultSchema,
  type BriefInProgressReply,
  type BriefResult
} from '../shared/live-coach/brief'
import { CoachMeetingContextSchema, type CoachMeetingContext } from '../shared/live-coach/meeting-context'
import { ConsentReplySchema, type ConsentState } from '../shared/live-coach/consent'
import {
  COACH_SOURCES_IPC,
  CoachSourcesListReplySchema,
  CoachSourcesQueryReplySchema,
  CoachSourcesQueryRequestSchema,
  type CoachSourceStatus,
  type CoachSourceTip
} from '../shared/live-coach/sources'
import {
  COMPANY_INTEL_IPC,
  IntelCuesReplySchema,
  IntelSourcesReplySchema,
  IntelTestReplySchema,
  type IntelBrief,
  type IntelSourceStatus,
  type IntelTestReply
} from '../shared/live-coach/company-intel'
import {
  MONID_PREP_IPC,
  MonidMeetingPrepResultSchema,
  MonidSecondBrainSyncResultSchema,
  MonidStatusSchema,
  type MonidAttendeeQuery,
  type MonidMeetingPrepRequest,
  type MonidMeetingPrepResult,
  type MonidSecondBrainSyncResult,
  type MonidStatus
} from '../shared/monid-prep'
import {
  COACH_QA_ARG,
  QA_CHANNELS,
  QA_EVENT_SOURCE,
  type QaBrainFixture,
  type QaEvent,
  type QaLine,
  type ShareSignal
} from '../shared/live-coach/qa'

/** Dev QA bridge: puts the page into a harness meeting and feeds it. It exists only when main answered the probe. */
export interface LiveCoachQaApi {
  start(): void
  stop(): void
  feed(lines: readonly QaLine[]): Promise<{ ok: boolean }>
  share(signal: ShareSignal): Promise<{ ok: boolean }>
  /** Writes a brain fixture into the profile the app was launched with. */
  seedBrain(fixture: QaBrainFixture): Promise<{ ok: boolean }>
  state(): Promise<unknown>
}

const QA_PROBES = 15
const QA_PROBE_GAP_MS = 1000

/**
 * A meeting event reaches the coach hook as a window message, which crosses the preload boundary. Lines are
 * delivered only after main validated and kept them, so the page never sees a line the harness refused.
 */
export function createLiveCoachQaApi(ipc: Pick<IpcRenderer, 'invoke'>, post: (event: QaEvent) => void): LiveCoachQaApi {
  const reply = async (channel: string, arg: unknown): Promise<{ ok: boolean }> => {
    const answer = (await ipc.invoke(channel, arg)) as { ok?: boolean } | undefined
    return { ok: answer?.ok === true }
  }
  return {
    start: () => post({ source: QA_EVENT_SOURCE, type: 'start' }),
    stop: () => post({ source: QA_EVENT_SOURCE, type: 'stop' }),
    async feed(lines) {
      const result = await reply(QA_CHANNELS.feed, lines)
      if (result.ok) post({ source: QA_EVENT_SOURCE, type: 'lines', lines })
      return result
    },
    share: (signal) => reply(QA_CHANNELS.share, signal),
    seedBrain: (fixture) => reply(QA_CHANNELS.seedBrain, fixture),
    state: () => ipc.invoke(QA_CHANNELS.state)
  }
}

/** True only when main started this window with the QA launch argument. A page cannot add to the launch arguments. */
const coachQaFlagged = (argv: readonly string[]): boolean => argv.includes(COACH_QA_ARG)

/**
 * Without the launch argument this sends no probe, exposes nothing and starts no timer. With it, asks main whether the
 * harness is on and exposes the bridge only on a yes.
 */
export async function exposeLiveCoachQa(
  ipc: Pick<IpcRenderer, 'invoke'>,
  expose: (api: LiveCoachQaApi) => void,
  post: (event: QaEvent) => void,
  wait: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  argv: readonly string[] = process.argv
): Promise<void> {
  if (!coachQaFlagged(argv)) return
  for (let attempt = 0; attempt < QA_PROBES; attempt += 1) {
    try {
      const answer = (await ipc.invoke(QA_CHANNELS.enabled)) as { ok?: boolean } | undefined
      if (answer?.ok === true) return expose(createLiveCoachQaApi(ipc, post))
    } catch {
      // No handler, or no owner yet: ask again shortly.
    }
    await wait(QA_PROBE_GAP_MS)
  }
}

/**
 * Live coach bridge. Replies are re-validated here; anything unexpected is a failed check, and the coach stays off.
 * `qa` is the launch argument's answer, fixed when the preload runs: the page reads it through the bridge and cannot
 * change it, which is what lets the page-side QA hook trust it.
 */
export function createLiveCoachPreloadApi(
  ipc: Pick<IpcRenderer, 'invoke'> & Partial<Pick<IpcRenderer, 'on' | 'removeListener'>>,
  argv: readonly string[] = process.argv
): {
  liveCoach: {
    qa: boolean
    analyze(request: CoachAnalyzeRequest): Promise<CoachAnalyzeResult>
    /** Asks main whether the coach's model check could run now. Only a clear yes is a yes. */
    modelReady(): Promise<boolean>
    orgCoachingOff(): Promise<boolean>
    consentGet(meetingKey: string): Promise<ConsentState>
    consentSet(meetingKey: string, state: 'accepted' | 'refused'): Promise<ConsentState>
    briefGet(meetingKey?: string): Promise<BriefResult>
    briefRefresh(meetingKey?: string): Promise<BriefResult>
    /** Asks main whether this meeting is the one under way. Only a clear yes is a yes. */
    briefInProgress(meetingKey: string): Promise<boolean>
    /** The same question, plus the calendar end when main knows it. Unknown is a no and a null end. */
    briefInProgressDetail(meetingKey: string): Promise<BriefInProgressReply>
    /** Main says a brief is ready for the next meeting. Returns the unsubscribe. */
    onBriefDue(listener: (meetingKey: string) => void): () => void
    /** Account context for the meeting under way. Malformed answers are unavailable. */
    contextGet(): Promise<CoachMeetingContext>
    /** Asks main to attach a saved meeting file. A null title uses the account that was pinned or shown. */
    contextLink(request: { file: string; title: string | null }): Promise<{ ok: boolean }>
    /** Freezes the account on screen. No payload. A later calendar change does not clear it. */
    contextPin(): Promise<void>
    /** The connections the person can switch on for the coach. An unreadable reply is an empty list. */
    sourcesList(): Promise<CoachSourceStatus[]>
    /** Tips from the allowed connections for this meeting. An unreadable reply is no tips. */
    sourcesQuery(request: {
      meetingStartedAt: number
      company: string | null
      topics: string[]
    }): Promise<CoachSourceTip[]>
    /** Company intel sources with their tier and switch. An unreadable reply is an empty list. */
    intelSources(): Promise<IntelSourceStatus[]>
    /** QA: the brief for a typed company name. The name is the only thing sent. */
    intelTest(company: string): Promise<IntelTestReply>
    /** In a call: what main already holds about the company. Company names only go out; null when nothing is held. */
    /** Before a call: the cited company intel main fetched for the next meeting. Null when none is held. */
    intelBrief(): Promise<IntelBrief | null>
    intelCues(request: { meetingStartedAt: number; mentions: string[] }): Promise<IntelBrief | null>
    monidPrep: {
      status(): Promise<MonidStatus>
      saveKey(apiKey: string): Promise<MonidStatus>
      clearKey(): Promise<{ ok: boolean }>
      enrichPerson(query: MonidAttendeeQuery): Promise<MonidMeetingPrepResult>
      enrichMeeting(request: MonidMeetingPrepRequest): Promise<MonidMeetingPrepResult>
      syncSecondBrain(prep: MonidMeetingPrepResult): Promise<MonidSecondBrainSyncResult>
    }
  }
} {
  /** An unreadable or malformed reply is `unavailable`: the brief shows nothing it could not read. */
  const briefReply = async (channel: string, meetingKey: string | undefined): Promise<BriefResult> => {
    try {
      const parsed = BriefResultSchema.safeParse(
        await ipc.invoke(channel, meetingKey === undefined ? {} : { meetingKey })
      )
      return parsed.success ? parsed.data : { kind: 'unavailable' }
    } catch {
      return { kind: 'unavailable' }
    }
  }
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
      qa: coachQaFlagged(argv),
      async analyze(request) {
        try {
          const parsed = CoachAnalyzeResultSchema.safeParse(await ipc.invoke(LIVE_COACH_IPC.analyze, request))
          return parsed.success ? parsed.data : { kind: 'failed' }
        } catch {
          return { kind: 'failed' }
        }
      },
      async modelReady() {
        try {
          const parsed = CoachModelReadyReplySchema.safeParse(await ipc.invoke(LIVE_COACH_IPC.modelReady))
          return parsed.success && parsed.data.ready
        } catch {
          return false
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
      consentSet: (meetingKey, state) => consentReply(LIVE_COACH_IPC.consentSet, { meetingKey, state }),
      briefGet: (meetingKey) => briefReply(LIVE_COACH_IPC.briefGet, meetingKey),
      briefRefresh: (meetingKey) => briefReply(LIVE_COACH_IPC.briefRefresh, meetingKey),
      async briefInProgress(meetingKey) {
        try {
          const parsed = BriefInProgressReplySchema.safeParse(
            await ipc.invoke(LIVE_COACH_IPC.briefInProgress, { meetingKey })
          )
          return parsed.success && parsed.data.inProgress
        } catch {
          return false
        }
      },
      async briefInProgressDetail(meetingKey) {
        try {
          const parsed = BriefInProgressReplySchema.safeParse(
            await ipc.invoke(LIVE_COACH_IPC.briefInProgress, { meetingKey })
          )
          if (!parsed.success) return { inProgress: false, plannedEndMs: null }
          return { inProgress: parsed.data.inProgress, plannedEndMs: parsed.data.plannedEndMs ?? null }
        } catch {
          return { inProgress: false, plannedEndMs: null }
        }
      },
      async sourcesList() {
        try {
          const parsed = CoachSourcesListReplySchema.safeParse(await ipc.invoke(COACH_SOURCES_IPC.list))
          return parsed.success ? parsed.data.sources : []
        } catch {
          return []
        }
      },
      async sourcesQuery(request) {
        const checked = CoachSourcesQueryRequestSchema.safeParse(request)
        if (!checked.success) return []
        try {
          const parsed = CoachSourcesQueryReplySchema.safeParse(await ipc.invoke(COACH_SOURCES_IPC.query, checked.data))
          return parsed.success ? parsed.data.tips : []
        } catch {
          return []
        }
      },
      async intelSources() {
        try {
          const parsed = IntelSourcesReplySchema.safeParse(await ipc.invoke(COMPANY_INTEL_IPC.sources))
          return parsed.success ? parsed.data.sources : []
        } catch {
          return []
        }
      },
      async intelTest(company) {
        try {
          const parsed = IntelTestReplySchema.safeParse(await ipc.invoke(COMPANY_INTEL_IPC.test, { company }))
          return parsed.success ? parsed.data : { kind: 'off', brief: null }
        } catch {
          return { kind: 'off', brief: null }
        }
      },
      async intelBrief() {
        try {
          const parsed = IntelCuesReplySchema.safeParse(await ipc.invoke(COMPANY_INTEL_IPC.brief))
          return parsed.success ? parsed.data.brief : null
        } catch {
          return null
        }
      },
      async intelCues(request) {
        try {
          const parsed = IntelCuesReplySchema.safeParse(await ipc.invoke(COMPANY_INTEL_IPC.cues, request))
          return parsed.success ? parsed.data.brief : null
        } catch {
          return null
        }
      },
      async contextGet() {
        try {
          const parsed = CoachMeetingContextSchema.safeParse(await ipc.invoke(LIVE_COACH_IPC.contextGet))
          return parsed.success ? parsed.data : { kind: 'unavailable' as const }
        } catch {
          return { kind: 'unavailable' as const }
        }
      },
      async contextLink(request) {
        try {
          const answer = (await ipc.invoke(LIVE_COACH_IPC.contextLink, request)) as { ok?: boolean } | undefined
          return { ok: answer?.ok === true }
        } catch {
          return { ok: false }
        }
      },
      async contextPin() {
        try {
          await ipc.invoke(LIVE_COACH_IPC.contextPin)
        } catch {
          return
        }
      },
      onBriefDue(listener) {
        const handler = (_event: unknown, payload: unknown): void => {
          const key = (payload as { meetingKey?: unknown } | null)?.meetingKey
          if (typeof key === 'string' && /^\d{1,16}$/.test(key)) listener(key)
        }
        ipc.on?.(BRIEF_DUE_EVENT, handler)
        return () => void ipc.removeListener?.(BRIEF_DUE_EVENT, handler)
      },
      monidPrep: {
        async status() {
          const fallback: MonidStatus = {
            configured: false,
            enabled: false,
            autoSecondBrain: false,
            vaultSyncFolder: '',
            workspaceName: null,
            balanceUsd: null,
            heldUsd: null
          }
          try {
            const parsed = MonidStatusSchema.safeParse(await ipc.invoke(MONID_PREP_IPC.status))
            return parsed.success ? parsed.data : fallback
          } catch {
            return fallback
          }
        },
        async saveKey(apiKey) {
          const fallback: MonidStatus = {
            configured: false,
            enabled: false,
            autoSecondBrain: false,
            vaultSyncFolder: '',
            workspaceName: null,
            balanceUsd: null,
            heldUsd: null,
            error: 'Could not save Monid API key.'
          }
          try {
            const parsed = MonidStatusSchema.safeParse(await ipc.invoke(MONID_PREP_IPC.saveKey, { apiKey }))
            return parsed.success ? parsed.data : fallback
          } catch {
            return fallback
          }
        },
        async clearKey() {
          try {
            const answer = (await ipc.invoke(MONID_PREP_IPC.clearKey)) as { ok?: boolean } | undefined
            return { ok: answer?.ok === true }
          } catch {
            return { ok: false }
          }
        },
        async enrichPerson(query) {
          const fallback: MonidMeetingPrepResult = {
            ok: false,
            subject: `Contact prep: ${query.name}`,
            generatedAtIso: new Date().toISOString(),
            company: null,
            people: [],
            estimatedCostUsd: 0,
            error: 'Monid lookup failed.'
          }
          try {
            const parsed = MonidMeetingPrepResultSchema.safeParse(await ipc.invoke(MONID_PREP_IPC.enrichPerson, query))
            return parsed.success ? parsed.data : fallback
          } catch {
            return fallback
          }
        },
        async enrichMeeting(request) {
          const fallback: MonidMeetingPrepResult = {
            ok: false,
            subject: request.subject,
            generatedAtIso: new Date().toISOString(),
            company: null,
            people: [],
            estimatedCostUsd: 0,
            error: 'Monid meeting prep failed.'
          }
          try {
            const parsed = MonidMeetingPrepResultSchema.safeParse(
              await ipc.invoke(MONID_PREP_IPC.enrichMeeting, request)
            )
            return parsed.success ? parsed.data : fallback
          } catch {
            return fallback
          }
        },
        async syncSecondBrain(prep) {
          const fallback: MonidSecondBrainSyncResult = {
            ok: false,
            foundationPeoplePaths: [],
            vaultNotePath: null,
            error: 'Could not sync to Second Brain.'
          }
          try {
            const parsed = MonidSecondBrainSyncResultSchema.safeParse(
              await ipc.invoke(MONID_PREP_IPC.syncSecondBrain, { prep })
            )
            return parsed.success ? parsed.data : fallback
          } catch {
            return fallback
          }
        }
      }
    }
  }
}
