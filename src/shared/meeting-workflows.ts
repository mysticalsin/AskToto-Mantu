/**
 * Shared schemas, types, and IPC channel names for Track C meeting workflows:
 * call detection & smart auto-stop, recap templates, auto-filing rules,
 * meeting continuation & scratchpad notes, quick voice memos, and daily digest.
 */
import { z } from 'zod'

export const MEETING_WORKFLOWS_IPC = {
  getDetectionConfig: 'meetingWorkflows:getDetectionConfig',
  updateDetectionConfig: 'meetingWorkflows:updateDetectionConfig',
  dismissDetectedCall: 'meetingWorkflows:dismissDetectedCall',
  listRecapTemplates: 'meetingWorkflows:listRecapTemplates',
  saveRecapTemplate: 'meetingWorkflows:saveRecapTemplate',
  deleteRecapTemplate: 'meetingWorkflows:deleteRecapTemplate',
  matchRecapTemplate: 'meetingWorkflows:matchRecapTemplate',
  getDefaultRecapTemplate: 'meetingWorkflows:getDefaultRecapTemplate',
  setDefaultRecapTemplate: 'meetingWorkflows:setDefaultRecapTemplate',
  listAutoFilingRules: 'meetingWorkflows:listAutoFilingRules',
  saveAutoFilingRule: 'meetingWorkflows:saveAutoFilingRule',
  deleteAutoFilingRule: 'meetingWorkflows:deleteAutoFilingRule',
  resolveAutoFiling: 'meetingWorkflows:resolveAutoFiling',
  continueMeeting: 'meetingWorkflows:continueMeeting',
  saveScratchpadNotes: 'meetingWorkflows:saveScratchpadNotes',
  createVoiceMemo: 'meetingWorkflows:createVoiceMemo',
  listVoiceMemos: 'meetingWorkflows:listVoiceMemos',
  deleteVoiceMemo: 'meetingWorkflows:deleteVoiceMemo',
  searchVoiceMemos: 'meetingWorkflows:searchVoiceMemos',
  getDailyDigest: 'meetingWorkflows:getDailyDigest'
} as const

export const DETECTED_CALL_PLATFORMS = ['teams', 'zoom', 'google-meet', 'webex', 'slack-huddle'] as const
export const DetectedCallPlatformSchema = z.enum(DETECTED_CALL_PLATFORMS)
export type DetectedCallPlatform = z.infer<typeof DetectedCallPlatformSchema>

export const AUTO_STOP_REASONS = [
  'call_window_closed',
  'weak_inactivity',
  'calendar_ended_quiet',
  'tracked_audio_ended',
  'continuous_silence_failsafe'
] as const
export const AutoStopReasonSchema = z.enum(AUTO_STOP_REASONS)
export type AutoStopReason = z.infer<typeof AutoStopReasonSchema>

export const MeetingDetectionConfigSchema = z
  .object({
    autoDetectCalls: z.boolean().default(false),
    smartAutoStop: z.boolean().default(true),
    silenceStopMinutes: z.number().int().min(1).max(120).default(15),
    rejoinGraceSeconds: z.number().int().min(10).max(600).default(90)
  })
  .strict()
export type MeetingDetectionConfig = z.infer<typeof MeetingDetectionConfigSchema>

export const DEFAULT_MEETING_DETECTION_CONFIG: MeetingDetectionConfig = {
  autoDetectCalls: false,
  smartAutoStop: true,
  silenceStopMinutes: 15,
  rejoinGraceSeconds: 90
}

export const MeetingDetectionConfigPatchSchema = z
  .object({
    autoDetectCalls: z.boolean().optional(),
    smartAutoStop: z.boolean().optional(),
    silenceStopMinutes: z.number().int().min(1).max(120).optional(),
    rejoinGraceSeconds: z.number().int().min(10).max(600).optional()
  })
  .strict()
export type MeetingDetectionConfigPatch = z.infer<typeof MeetingDetectionConfigPatchSchema>

export const DetectedMeetingPromptSchema = z
  .object({
    callKey: z.string().min(1).max(200),
    platform: DetectedCallPlatformSchema,
    title: z.string().max(240),
    message: z.string().min(1).max(240),
    detectedAt: z.number().int().nonnegative(),
    confidence: z.enum(['high', 'medium']),
    signals: z.array(z.string().max(64)).max(12),
    calendarEventId: z.string().max(200).optional()
  })
  .strict()
export type DetectedMeetingPrompt = z.infer<typeof DetectedMeetingPromptSchema>

export const DismissDetectedCallInputSchema = z
  .object({
    callKey: z.string().trim().min(1).max(200)
  })
  .strict()
export type DismissDetectedCallInput = z.infer<typeof DismissDetectedCallInputSchema>

export const RecapTemplateSchema = z
  .object({
    id: z.string().trim().min(1).max(80),
    name: z.string().trim().min(1).max(80),
    description: z.string().trim().max(240),
    sections: z.array(z.string().trim().min(1).max(100)).min(1).max(16),
    matchKeywords: z.array(z.string().trim().min(1).max(64)).max(24),
    builtIn: z.boolean()
  })
  .strict()
export type RecapTemplate = z.infer<typeof RecapTemplateSchema>

export const SaveRecapTemplateInputSchema = z
  .object({
    id: z.string().trim().min(1).max(80).optional(),
    name: z.string().trim().min(1).max(80),
    description: z.string().trim().max(240).default(''),
    sections: z.array(z.string().trim().min(1).max(100)).min(1).max(16),
    matchKeywords: z.array(z.string().trim().min(1).max(64)).max(24).default([])
  })
  .strict()
export type SaveRecapTemplateInput = z.infer<typeof SaveRecapTemplateInputSchema>

export const SetDefaultRecapTemplateInputSchema = z.object({ id: z.string().trim().min(1).max(80).nullable() }).strict()

export const MatchRecapTemplateInputSchema = z
  .object({
    title: z.string().max(300)
  })
  .strict()

export const AUTO_FILING_MATCH_TYPES = ['person', 'company', 'series', 'title'] as const
export const AutoFilingMatchTypeSchema = z.enum(AUTO_FILING_MATCH_TYPES)
export type AutoFilingMatchType = z.infer<typeof AutoFilingMatchTypeSchema>

export const AutoFilingRuleSchema = z
  .object({
    id: z.string().trim().min(1).max(80),
    matchType: AutoFilingMatchTypeSchema,
    pattern: z.string().trim().min(1).max(160),
    targetFolder: z.string().trim().min(1).max(240),
    tags: z.array(z.string().trim().min(1).max(48)).max(16),
    enabled: z.boolean()
  })
  .strict()
export type AutoFilingRule = z.infer<typeof AutoFilingRuleSchema>

export const SaveAutoFilingRuleInputSchema = z
  .object({
    id: z.string().trim().min(1).max(80).optional(),
    matchType: AutoFilingMatchTypeSchema,
    pattern: z.string().trim().min(1).max(160),
    targetFolder: z.string().trim().min(1).max(240),
    tags: z.array(z.string().trim().min(1).max(48)).max(16).default([]),
    enabled: z.boolean().default(true)
  })
  .strict()
export type SaveAutoFilingRuleInput = z.infer<typeof SaveAutoFilingRuleInputSchema>

export const AutoFilingContextSchema = z
  .object({
    title: z.string().max(300),
    attendees: z.array(z.string().max(160)).max(64).default([]),
    companies: z.array(z.string().max(160)).max(32).default([]),
    seriesName: z.string().max(240).optional()
  })
  .strict()
export type AutoFilingContext = z.infer<typeof AutoFilingContextSchema>

export const AutoFilingResolutionSchema = z
  .object({
    matched: z.boolean(),
    rule: AutoFilingRuleSchema.nullable(),
    targetFolder: z.string().nullable(),
    tags: z.array(z.string())
  })
  .strict()
export type AutoFilingResolution = z.infer<typeof AutoFilingResolutionSchema>

export const ContinueMeetingInputSchema = z
  .object({
    filePath: z.string().trim().min(1).max(600),
    transcript: z.string().trim().min(1).max(200_000),
    scratchpadNotes: z.array(z.string().trim().min(1).max(500)).max(100).default([]),
    durationMin: z.number().min(0).max(1440).optional(),
    continuedAt: z.string().max(64).optional()
  })
  .strict()
export type ContinueMeetingInput = z.infer<typeof ContinueMeetingInputSchema>

export const SaveScratchpadNotesInputSchema = z
  .object({
    filePath: z.string().trim().min(1).max(600),
    notes: z.array(z.string().trim().min(1).max(500)).min(1).max(100),
    timestamp: z.string().max(64).optional()
  })
  .strict()
export type SaveScratchpadNotesInput = z.infer<typeof SaveScratchpadNotesInputSchema>

export const VOICE_MEMO_SOURCES = ['desktop', 'phone'] as const
export const VoiceMemoSourceSchema = z.enum(VOICE_MEMO_SOURCES)
export type VoiceMemoSource = z.infer<typeof VoiceMemoSourceSchema>

export const VoiceMemoRecordSchema = z
  .object({
    id: z.string().trim().min(1).max(80),
    createdAt: z.string().min(1).max(64),
    durationSec: z.number().min(0).max(86_400),
    transcript: z.string().max(50_000),
    title: z.string().trim().min(1).max(160),
    source: VoiceMemoSourceSchema,
    tags: z.array(z.string().trim().min(1).max(48)).max(16)
  })
  .strict()
export type VoiceMemoRecord = z.infer<typeof VoiceMemoRecordSchema>

export const CreateVoiceMemoInputSchema = z
  .object({
    transcript: z.string().trim().min(1).max(50_000),
    title: z.string().trim().min(1).max(160).optional(),
    durationSec: z.number().min(0).max(86_400).default(0),
    source: VoiceMemoSourceSchema.default('desktop'),
    tags: z.array(z.string().trim().min(1).max(48)).max(16).default([]),
    createdAt: z.string().min(1).max(64).optional()
  })
  .strict()
export type CreateVoiceMemoInput = z.infer<typeof CreateVoiceMemoInputSchema>

export const SearchVoiceMemosInputSchema = z
  .object({
    query: z.string().max(200)
  })
  .strict()

export const DeleteByIdInputSchema = z
  .object({
    id: z.string().trim().min(1).max(80)
  })
  .strict()

export const DAILY_DIGEST_ENTRY_KINDS = ['meeting', 'memo', 'dictation'] as const
export const DailyDigestEntryKindSchema = z.enum(DAILY_DIGEST_ENTRY_KINDS)
export type DailyDigestEntryKind = z.infer<typeof DailyDigestEntryKindSchema>

export const DailyDigestEntrySchema = z
  .object({
    id: z.string().min(1).max(120),
    kind: DailyDigestEntryKindSchema,
    title: z.string().max(200),
    timestamp: z.string().min(1).max(64),
    /** Absent when the words could not be read just now. */
    wordCount: z.number().int().nonnegative().optional(),
    durationSec: z.number().nonnegative().optional(),
    preview: z.string().max(400).optional()
  })
  .strict()
export type DailyDigestEntry = z.infer<typeof DailyDigestEntrySchema>

/** The words of these entries, and whether one of them could not be counted. */
export function digestWordTotal(entries: readonly Pick<DailyDigestEntry, 'wordCount'>[]): {
  count: number
  partial: boolean
} {
  return {
    count: entries.reduce((sum, entry) => sum + (entry.wordCount ?? 0), 0),
    partial: entries.some((entry) => entry.wordCount === undefined)
  }
}

export const DailyDigestBlockSchema = z
  .object({
    slotStart: z.string().min(1).max(16),
    slotEnd: z.string().min(1).max(16),
    slotStartMs: z.number().int().nonnegative(),
    wordCount: z.number().int().nonnegative(),
    entries: z.array(DailyDigestEntrySchema)
  })
  .strict()
export type DailyDigestBlock = z.infer<typeof DailyDigestBlockSchema>

export const DailyDigestSummarySchema = z
  .object({
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    meetingCount: z.number().int().nonnegative(),
    memoCount: z.number().int().nonnegative(),
    dictationCount: z.number().int().nonnegative(),
    totalWords: z.number().int().nonnegative(),
    blocks: z.array(DailyDigestBlockSchema),
    markdown: z.string()
  })
  .strict()
export type DailyDigestSummary = z.infer<typeof DailyDigestSummarySchema>

export const GetDailyDigestInputSchema = z
  .object({
    date: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional()
  })
  .strict()
