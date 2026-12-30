/**
 * IPC handlers for Track C meeting workflows:
 * - Meeting Detection & Smart Auto-Stop config + call dismissal
 * - Recap Templates CRUD + keyword matcher
 * - Smart Auto-Filing Rules CRUD + resolver
 * - Meeting Continuation & live Scratchpad save
 * - Quick Voice Memos CRUD + search
 * - Chronological Daily Digest
 *
 * Every channel is guarded by `sender-auth.ts` (`main-window-top`) and `requireAuth()`,
 * and strictly validates payloads against Zod schemas in `@shared/meeting-workflows`.
 */
import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import type { ZodType } from 'zod'
import {
  AutoFilingContextSchema,
  ContinueMeetingInputSchema,
  CreateVoiceMemoInputSchema,
  DEFAULT_MEETING_DETECTION_CONFIG,
  DeleteByIdInputSchema,
  DismissDetectedCallInputSchema,
  GetDailyDigestInputSchema,
  MEETING_WORKFLOWS_IPC,
  MatchRecapTemplateInputSchema,
  MeetingDetectionConfigPatchSchema,
  SaveAutoFilingRuleInputSchema,
  SaveRecapTemplateInputSchema,
  SaveScratchpadNotesInputSchema,
  SetDefaultRecapTemplateInputSchema,
  SearchVoiceMemosInputSchema,
  type AutoFilingResolution,
  type AutoFilingRule,
  type DailyDigestSummary,
  type MeetingDetectionConfig,
  type RecapTemplate,
  type VoiceMemoRecord
} from '@shared/meeting-workflows'
import type { AutoFilingRuleStore } from '../features/meetings/meeting-auto-filer'
import type { ContinuationResult } from '../features/meetings/meeting-continuation'
import type { MeetingDetector } from '../features/meetings/meeting-detector'
import type { RecapTemplateStore } from '../features/meetings/recap-templates'
import {
  buildDailyDigest,
  type DigestDictationItem,
  type DigestMeetingItem,
  localDay
} from '../features/memos/daily-digest'
import type { VoiceMemoStore } from '../features/memos/voice-memo-store'
import type { AuthorizeSender, SenderEventLike } from './sender-auth'

export interface MeetingWorkflowsIpcDependencies {
  ipcMain: Pick<IpcMain, 'handle'>
  authorizeSender: AuthorizeSender
  requireAuth(): boolean
  getDetectionConfig(): Promise<MeetingDetectionConfig> | MeetingDetectionConfig
  updateDetectionConfig(
    patch: Partial<MeetingDetectionConfig>
  ): Promise<MeetingDetectionConfig> | MeetingDetectionConfig
  detector: Pick<MeetingDetector, 'dismiss'>
  templates: Pick<RecapTemplateStore, 'list' | 'save' | 'remove' | 'match' | 'chosen' | 'choose'>
  autoFiler: Pick<AutoFilingRuleStore, 'list' | 'save' | 'remove' | 'resolve'>
  continueMeeting(input: {
    filePath: string
    transcript: string
    scratchpadNotes: string[]
    durationMin?: number
    continuedAt?: string
  }): Promise<ContinuationResult>
  saveScratchpadNotes(input: { filePath: string; notes: string[]; timestamp?: string }): Promise<string>
  voiceMemos: Pick<VoiceMemoStore, 'create' | 'list' | 'delete' | 'search'>
  getDigestSources(date: string): Promise<{
    meetings: DigestMeetingItem[]
    dictations: DigestDictationItem[]
  }>
}

function todayDateIso(): string {
  return localDay(new Date())
}

export function registerMeetingWorkflowsIpc(deps: MeetingWorkflowsIpcDependencies): void {
  const guard = (event: IpcMainInvokeEvent, surface: string): boolean => {
    deps.authorizeSender(event as unknown as SenderEventLike, {
      surface: `meeting.workflows.${surface}`,
      requireOwner: false,
      allowedFrames: 'main-window-top'
    })
    return deps.requireAuth()
  }

  const handleRead = <R>(channel: string, surface: string, fallback: () => R, work: () => Promise<R> | R): void => {
    deps.ipcMain.handle(channel, async (event): Promise<R> => {
      if (!guard(event, surface)) return fallback()
      try {
        return await work()
      } catch {
        return fallback()
      }
    })
  }

  const handleValidated = <T, R>(
    channel: string,
    surface: string,
    schema: ZodType<T>,
    fallback: () => R,
    work: (data: T) => Promise<R> | R
  ): void => {
    deps.ipcMain.handle(channel, async (event, raw): Promise<R> => {
      const signedIn = guard(event, surface)
      const parsed = schema.safeParse(raw)
      if (!signedIn || !parsed.success) return fallback()
      try {
        return await work(parsed.data)
      } catch {
        return fallback()
      }
    })
  }

  const failAck = (): { ok: boolean } => ({ ok: false })
  const emptyFiling = (): AutoFilingResolution => ({
    matched: false,
    rule: null,
    targetFolder: null,
    tags: []
  })

  handleRead(
    MEETING_WORKFLOWS_IPC.getDetectionConfig,
    'getDetectionConfig',
    () => ({ ...DEFAULT_MEETING_DETECTION_CONFIG }),
    () => deps.getDetectionConfig()
  )

  handleValidated(
    MEETING_WORKFLOWS_IPC.updateDetectionConfig,
    'updateDetectionConfig',
    MeetingDetectionConfigPatchSchema,
    () => ({ ok: false, config: { ...DEFAULT_MEETING_DETECTION_CONFIG } }),
    async (patch) => ({ ok: true, config: await deps.updateDetectionConfig(patch) })
  )

  handleValidated(
    MEETING_WORKFLOWS_IPC.dismissDetectedCall,
    'dismissDetectedCall',
    DismissDetectedCallInputSchema,
    failAck,
    ({ callKey }) => {
      deps.detector.dismiss(callKey)
      return { ok: true }
    }
  )

  handleRead<RecapTemplate[]>(
    MEETING_WORKFLOWS_IPC.listRecapTemplates,
    'listRecapTemplates',
    () => [],
    () => deps.templates.list()
  )

  handleValidated(
    MEETING_WORKFLOWS_IPC.saveRecapTemplate,
    'saveRecapTemplate',
    SaveRecapTemplateInputSchema,
    (): { ok: boolean; template?: RecapTemplate } => ({ ok: false }),
    async (input) => ({ ok: true, template: await deps.templates.save(input) })
  )

  handleValidated(
    MEETING_WORKFLOWS_IPC.deleteRecapTemplate,
    'deleteRecapTemplate',
    DeleteByIdInputSchema,
    failAck,
    async ({ id }) => ({ ok: await deps.templates.remove(id) })
  )

  handleValidated(
    MEETING_WORKFLOWS_IPC.matchRecapTemplate,
    'matchRecapTemplate',
    MatchRecapTemplateInputSchema,
    (): RecapTemplate | null => null,
    ({ title }) => deps.templates.match(title)
  )

  handleRead<string | null>(
    MEETING_WORKFLOWS_IPC.getDefaultRecapTemplate,
    'getDefaultRecapTemplate',
    () => null,
    async () => (await deps.templates.chosen())?.id ?? null
  )

  handleValidated(
    MEETING_WORKFLOWS_IPC.setDefaultRecapTemplate,
    'setDefaultRecapTemplate',
    SetDefaultRecapTemplateInputSchema,
    failAck,
    async ({ id }) => ({ ok: ((await deps.templates.choose(id))?.id ?? null) === id })
  )

  handleRead<AutoFilingRule[]>(
    MEETING_WORKFLOWS_IPC.listAutoFilingRules,
    'listAutoFilingRules',
    () => [],
    () => deps.autoFiler.list()
  )

  handleValidated(
    MEETING_WORKFLOWS_IPC.saveAutoFilingRule,
    'saveAutoFilingRule',
    SaveAutoFilingRuleInputSchema,
    (): { ok: boolean; rule?: AutoFilingRule } => ({ ok: false }),
    async (input) => ({ ok: true, rule: await deps.autoFiler.save(input) })
  )

  handleValidated(
    MEETING_WORKFLOWS_IPC.deleteAutoFilingRule,
    'deleteAutoFilingRule',
    DeleteByIdInputSchema,
    failAck,
    async ({ id }) => ({ ok: await deps.autoFiler.remove(id) })
  )

  handleValidated(
    MEETING_WORKFLOWS_IPC.resolveAutoFiling,
    'resolveAutoFiling',
    AutoFilingContextSchema,
    emptyFiling,
    (ctx) => deps.autoFiler.resolve(ctx)
  )

  handleValidated(
    MEETING_WORKFLOWS_IPC.continueMeeting,
    'continueMeeting',
    ContinueMeetingInputSchema,
    (): { ok: boolean; segmentNumber?: number; totalDurationMin?: number | null } => ({ ok: false }),
    async (input) => {
      const res = await deps.continueMeeting(input)
      return { ok: true, segmentNumber: res.segmentNumber, totalDurationMin: res.totalDurationMin }
    }
  )

  handleValidated(
    MEETING_WORKFLOWS_IPC.saveScratchpadNotes,
    'saveScratchpadNotes',
    SaveScratchpadNotesInputSchema,
    failAck,
    async (input) => {
      await deps.saveScratchpadNotes(input)
      return { ok: true }
    }
  )

  handleValidated(
    MEETING_WORKFLOWS_IPC.createVoiceMemo,
    'createVoiceMemo',
    CreateVoiceMemoInputSchema,
    (): { ok: boolean; memo?: VoiceMemoRecord } => ({ ok: false }),
    async (input) => ({ ok: true, memo: await deps.voiceMemos.create(input) })
  )

  handleRead<VoiceMemoRecord[]>(
    MEETING_WORKFLOWS_IPC.listVoiceMemos,
    'listVoiceMemos',
    () => [],
    () => deps.voiceMemos.list()
  )

  handleValidated(
    MEETING_WORKFLOWS_IPC.deleteVoiceMemo,
    'deleteVoiceMemo',
    DeleteByIdInputSchema,
    failAck,
    async ({ id }) => ({ ok: await deps.voiceMemos.delete(id) })
  )

  handleValidated<{ query: string }, VoiceMemoRecord[]>(
    MEETING_WORKFLOWS_IPC.searchVoiceMemos,
    'searchVoiceMemos',
    SearchVoiceMemosInputSchema,
    () => [],
    ({ query }) => deps.voiceMemos.search(query)
  )

  deps.ipcMain.handle(MEETING_WORKFLOWS_IPC.getDailyDigest, async (event, raw): Promise<DailyDigestSummary> => {
    const signedIn = guard(event, 'getDailyDigest')
    const parsed = GetDailyDigestInputSchema.safeParse(raw ?? {})
    const date = parsed.success && parsed.data.date ? parsed.data.date : todayDateIso()
    if (!signedIn || !parsed.success) {
      return buildDailyDigest({ date, meetings: [], memos: [], dictations: [] })
    }
    // Meetings and dictations that cannot be read reject: the screen then offers to try again, and never shows an
    // empty day. A memo file that cannot be opened may stay so, and must not hide the rest of the day.
    const [sources, memos] = await Promise.all([deps.getDigestSources(date), deps.voiceMemos.list().catch(() => [])])
    return buildDailyDigest({
      date,
      meetings: sources.meetings,
      memos,
      dictations: sources.dictations
    })
  })
}
