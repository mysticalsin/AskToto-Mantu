/**
 * Shared IPC contract for dictation assist capabilities (R13, R16).
 *
 * Lives in its own module (like `dictation-memory.ts`) so `src/shared/ipc.ts` stays untouched.
 * Every channel is renderer -> main, gated by `authorizeSender` + `requireAuth()`, with strict Zod validation.
 */
import { z } from 'zod'

export const DICTATION_ASSIST_IPC = {
  getVoiceInsights: 'dictation-assist:getVoiceInsights',
  transformSelection: 'dictation-assist:transformSelection'
} as const

export const APP_SURFACES = ['code', 'terminal', 'chat', 'email', 'docs', 'default'] as const
export type SharedAppSurface = (typeof APP_SURFACES)[number]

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
