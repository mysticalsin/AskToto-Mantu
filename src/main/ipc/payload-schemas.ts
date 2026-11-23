/**
 * Strict payload schemas for the main-window IPC handlers in src/main/index.ts (SEC-212 W9). Every object schema is
 * `.strict()`: an unknown key is a refusal, not something the handler silently drops. Handlers keep their own
 * sender and sign-in gates and call `parseIpcPayload` after them.
 */
import { z } from 'zod'

/** The parsed payload, or undefined when it does not match. Never throws, never echoes the payload. */
export function parseIpcPayload<T>(schema: z.ZodType<T>, raw: unknown): T | undefined {
  const result = schema.safeParse(raw)
  return result.success ? result.data : undefined
}

/** Any JS number. NaN and Infinity are kept on purpose: the window handlers clamp them rather than refuse. */
const AnyNumber = z.custom<number>((value) => typeof value === 'number')

export const CloudSttStartPayloadSchema = z
  .object({
    provider: z.string().max(64),
    asrLanguage: z.string().max(64).optional(),
    pinnedLang: z.string().max(64).nullable().optional(),
    profileName: z.string().max(256).optional(),
    meetingId: z.string().max(128).optional(),
    captureId: z.string().max(128).optional()
  })
  .strict()

const MAX_SPEAKER_EMBED_SAMPLES = 16_000 * 30 // 30 s at 16 kHz, the same cap as parakeetFeed
export const SpeakerEmbedPayloadSchema = z
  .object({
    samples: z.instanceof(Float32Array).refine((samples) => samples.length <= MAX_SPEAKER_EMBED_SAMPLES),
    speaker: z.string().max(32),
    startedAt: z.number().optional()
  })
  .strict()

export const AskIdPayloadSchema = z.string().min(1).max(200)
export const ArmAudioPayloadSchema = z.boolean()

export const AnswerFeedbackPayloadSchema = z
  .object({
    rating: z.enum(['up', 'down']),
    kind: z.string().max(64).optional(),
    askId: z.string().max(200).optional()
  })
  .strict()

export const RecapPdfPayloadSchema = z
  .object({ markdown: z.string().max(5_000_000), title: z.string().max(500).optional() })
  .strict()

export const OpenMailDraftPayloadSchema = z
  .object({
    subject: z.string().max(2_000),
    body: z.string().max(1_000_000),
    meetingId: z.string().max(300).optional()
  })
  .strict()

export const WindowResizePayloadSchema = z.object({ height: AnyNumber, width: AnyNumber.optional() }).strict()
export const WindowMoveByPayloadSchema = z.object({ dx: AnyNumber, dy: AnyNumber }).strict()

/** One handle per channel, so src/main/index.ts imports a single name. */
export const PAYLOAD = {
  cloudSttStart: CloudSttStartPayloadSchema,
  speakerEmbed: SpeakerEmbedPayloadSchema,
  askCancel: AskIdPayloadSchema,
  armAudio: ArmAudioPayloadSchema,
  answerFeedback: AnswerFeedbackPayloadSchema,
  recapPdf: RecapPdfPayloadSchema,
  windowResize: WindowResizePayloadSchema,
  windowMoveBy: WindowMoveByPayloadSchema,
  openMailDraft: OpenMailDraftPayloadSchema
} as const
