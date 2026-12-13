/**
 * Shared IPC contract for dictation assist capabilities (R13, R15, R16).
 *
 * Lives in its own module (like `dictation-memory.ts`) so `src/shared/ipc.ts` stays untouched.
 * Every channel is renderer -> main, gated by `authorizeSender` + `requireAuth()`, with strict Zod validation.
 */
import { z } from 'zod'

export const DICTATION_ASSIST_IPC = {
  retranscribeLastClip: 'dictation-assist:retranscribeLastClip',
  listRecoverableClips: 'dictation-assist:listRecoverableClips',
  getVoiceInsights: 'dictation-assist:getVoiceInsights',
  transformSelection: 'dictation-assist:transformSelection'
} as const

export const APP_SURFACES = ['code', 'terminal', 'chat', 'email', 'docs', 'default'] as const
export type SharedAppSurface = (typeof APP_SURFACES)[number]

export const RecoverableClipViewSchema = z
  .object({
    id: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/),
    status: z.enum(['interrupted', 'completed']),
    createdAtMs: z.number().int().nonnegative(),
    updatedAtMs: z.number().int().nonnegative(),
    language: z.string().min(1).max(32),
    engine: z.string().min(1).max(64),
    appName: z.string().max(80),
    sampleRate: z.number().int().positive(),
    durationMs: z.number().int().nonnegative(),
    hasAudio: z.boolean(),
    lastTranscript: z.string().max(32_000).optional()
  })
  .strict()
export type RecoverableClipView = z.infer<typeof RecoverableClipViewSchema>

export const RecoverableClipListSchema = z
  .object({
    clips: z.array(RecoverableClipViewSchema).max(16)
  })
  .strict()
export type RecoverableClipList = z.infer<typeof RecoverableClipListSchema>

export const RetranscribeClipRequestSchema = z
  .object({
    clipId: z
      .string()
      .regex(/^[a-zA-Z0-9_-]{1,64}$/)
      .optional(),
    engine: z.string().trim().min(1).max(64).optional(),
    language: z.string().trim().min(1).max(32).optional()
  })
  .strict()
export type RetranscribeClipRequest = z.infer<typeof RetranscribeClipRequestSchema>

export const RetranscribeClipReplySchema = z
  .object({
    ok: z.boolean(),
    clipId: z.string().max(64),
    text: z.string().max(32_000).optional(),
    engine: z.string().max(64).optional(),
    language: z.string().max(32).optional(),
    reason: z.string().max(64).optional()
  })
  .strict()
export type RetranscribeClipReply = z.infer<typeof RetranscribeClipReplySchema>

export const VoiceInsightBucketSchema = z
  .object({
    words: z.number().int().nonnegative(),
    sessions: z.number().int().nonnegative(),
    avgWpm: z.number().int().nonnegative(),
    timeSavedSec: z.number().int().nonnegative()
  })
  .strict()
export type VoiceInsightBucketView = z.infer<typeof VoiceInsightBucketSchema>

export const VoiceInsightTopAppSchema = z
  .object({
    appName: z.string().min(1).max(60),
    appSurface: z.enum(APP_SURFACES),
    words: z.number().int().nonnegative(),
    sessions: z.number().int().nonnegative()
  })
  .strict()
export type VoiceInsightTopAppView = z.infer<typeof VoiceInsightTopAppSchema>

export const VoiceInsightsSummarySchema = z
  .object({
    today: VoiceInsightBucketSchema,
    last7d: VoiceInsightBucketSchema,
    last30d: VoiceInsightBucketSchema,
    allTime: VoiceInsightBucketSchema,
    topApps: z.array(VoiceInsightTopAppSchema).max(10),
    activeStreakDays: z.number().int().nonnegative(),
    telemetry: z
      .object({
        dictationSessions: z.number().int().nonnegative(),
        dictationWords: z.number().int().nonnegative(),
        dictationTimeSavedSec: z.number().int().nonnegative()
      })
      .strict()
  })
  .strict()
export type VoiceInsightsSummaryView = z.infer<typeof VoiceInsightsSummarySchema>

export const EMPTY_VOICE_INSIGHTS: VoiceInsightsSummaryView = {
  today: { words: 0, sessions: 0, avgWpm: 0, timeSavedSec: 0 },
  last7d: { words: 0, sessions: 0, avgWpm: 0, timeSavedSec: 0 },
  last30d: { words: 0, sessions: 0, avgWpm: 0, timeSavedSec: 0 },
  allTime: { words: 0, sessions: 0, avgWpm: 0, timeSavedSec: 0 },
  topApps: [],
  activeStreakDays: 0,
  telemetry: {
    dictationSessions: 0,
    dictationWords: 0,
    dictationTimeSavedSec: 0
  }
}

export const TransformSelectionRequestSchema = z
  .object({
    selection: z.string().min(1).max(32_000),
    instruction: z.string().min(1).max(500),
    beforeContext: z.string().max(400).optional(),
    afterContext: z.string().max(400).optional()
  })
  .strict()
export type TransformSelectionRequest = z.infer<typeof TransformSelectionRequestSchema>

export const TransformSelectionReplySchema = z
  .object({
    ok: z.boolean(),
    text: z.string().max(64_000),
    mode: z.enum(['local', 'semantic', 'none']),
    action: z.string().max(40).optional(),
    reason: z.string().max(40).optional()
  })
  .strict()
export type TransformSelectionReply = z.infer<typeof TransformSelectionReplySchema>
