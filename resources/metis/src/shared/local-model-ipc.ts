import { z } from 'zod'

// ─── Métis Local (on-device LLM) — bundled model readiness (see main/llm/local-models.ts) ─────────────
// ipc.ts is bundled into the renderer too, so it cannot import local-models.ts (touches node:fs/electron
// at module scope), so this structurally mirrors its renderer-safe summary. `.strict()` prevents a future
// path, port, or session key from silently crossing the main-to-renderer boundary.

/** Renderer-safe readiness for the installed compact model and optional downloaded models. A broken
 * bundle needs repair/reinstall; a failed optional download needs Retry, not a new installer. */
export const LocalModelSummarySchema = z
  .object({
    id: z.string(),
    label: z.string(),
    minTotalRamGB: z.number(),
    ready: z.boolean(),
    source: z.enum(['bundled', 'download']).optional(),
    unavailableReason: z
      .enum([
        'invalid-bundle',
        'insufficient-ram',
        'insufficient-disk',
        'downloading',
        'download-failed',
        'not-downloaded'
      ])
      .nullable(),
    /** 0..1 while `unavailableReason === 'downloading'`, 0 otherwise. */
    downloadProgress: z.number().min(0).max(1),
    /** Concrete refuse/fail reason while `unavailableReason === 'download-failed'`. */
    downloadError: z.string().max(2000).nullable().optional()
  })
  .strict()
export type LocalModelSummary = z.infer<typeof LocalModelSummarySchema>

/** Content-free post-meeting latency spans (M2-0430), measured in the renderer from the Stop click. */
export const WRITEUP_SPANS = ['stop_to_transcript_saved', 'stop_to_first_recap_token', 'stop_to_recap_done'] as const
export type WriteupSpan = (typeof WRITEUP_SPANS)[number]
export const WriteupSpanPayloadSchema = z
  .object({
    span: z.enum(WRITEUP_SPANS),
    ms: z
      .number()
      .int()
      .min(0)
      .max(24 * 60 * 60_000)
  })
  .strict()
export type WriteupSpanPayload = z.infer<typeof WriteupSpanPayloadSchema>

/** Settings' view of Apple's on-device engine. 'unlicensed' needs the owner to accept the CLI terms. */
export const APPLE_ENGINE_STATUSES = ['unsupported', 'disabled', 'available', 'unlicensed', 'unavailable'] as const
export type AppleEngineStatus = (typeof APPLE_ENGINE_STATUSES)[number]
