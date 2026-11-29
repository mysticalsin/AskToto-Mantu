/**
 * vision-fallback.ts: a screenshot ask is answered from what the on-device OCR read off the frame.
 *
 * The frame itself is never sent to Dust, a cloud vision model, or an LLM to be read. The text is main-assembled
 * screen context, redacted like the ambient screen path when redaction is on, wrapped by the same untrusted-data
 * guard as every other screen context, and lives only in this one request: nothing here stores it, and it is never
 * logged. `answerFromScreenText` leaves a failed read untouched. `groundScreenshotAsk` is the ask gate: no reader
 * or an empty read drops the frame so nothing later can send it.
 */
import { redactSecrets } from '@shared/redact'

/** The fields of an ask this module reads or rewrites. */
export interface VisionFallbackRequest {
  mode: string
  prompt: string
  image?: string
  screenContext?: string
}

export interface VisionFallbackDeps {
  /** On-device text of one frame (base64 JPEG), or null when there is no engine or nothing legible. */
  read(image: string): Promise<string | null>
  redact: boolean
  log(message: string): void
}

/** What a screenshot ask with no typed question is sent as (the same default the vision prompt uses). */
export const DEFAULT_SCREEN_PROMPT = 'What is on my screen right now? Help me with it.'

/**
 * Rewrites a `vision` ask carrying a frame into an `answer` ask grounded in the frame's OCR text. Returns whether it did;
 * false leaves the request untouched.
 */
export async function answerFromScreenText(req: VisionFallbackRequest, deps: VisionFallbackDeps): Promise<boolean> {
  if (req.mode !== 'vision' || !req.image) return false
  let text: string | null
  try {
    text = await deps.read(req.image)
  } catch (err) {
    deps.log(`[screen-ocr] read for a text-only provider failed: ${err instanceof Error ? err.name : 'error'}`)
    return false
  }
  if (!text || !text.trim()) return false
  req.screenContext = deps.redact ? redactSecrets(text) : text
  req.mode = 'answer'
  req.image = undefined
  if (!req.prompt.trim()) req.prompt = DEFAULT_SCREEN_PROMPT
  return true
}

export type ScreenGrounding = 'skip' | 'grounded' | 'empty' | 'no-engine'

/**
 * Every screenshot ask. A missing reader or an empty read drops the frame. Neither case leaves an image a provider
 * could be asked to look at.
 */
export async function groundScreenshotAsk(
  req: VisionFallbackRequest,
  deps: VisionFallbackDeps & { hasReader: boolean }
): Promise<ScreenGrounding> {
  if (req.mode !== 'vision' || !req.image) return 'skip'
  if (!deps.hasReader) {
    req.image = undefined
    return 'no-engine'
  }
  const grounded = await answerFromScreenText(req, deps)
  if (!grounded) {
    req.image = undefined
    return 'empty'
  }
  return 'grounded'
}

const OCR_COPY_TTL_MS = 60_000

/**
 * The sharper OCR copy of the most recent capture, held in memory so the ask that follows that capture reads the better
 * frame. One slot, matched to the exact vision frame, handed out once, dropped after a minute. Main-only: it never
 * crosses IPC and is never written to disk.
 */
export function createOcrCopyMemory(opts: { now?: () => number } = {}): {
  remember(image: string, ocrImage: string | undefined): void
  take(image: string): string | undefined
  /** The held copy for this frame without handing it out (the follow-up memory keeps its own). */
  peek(image: string): string | undefined
  forget(): void
} {
  const now = opts.now ?? Date.now
  let slot: { image: string; ocrImage: string; at: number } | null = null
  return {
    remember(image, ocrImage) {
      slot = ocrImage ? { image, ocrImage, at: now() } : null
    },
    take(image) {
      if (!slot || slot.image !== image) return undefined
      const held = slot
      slot = null
      return now() - held.at <= OCR_COPY_TTL_MS ? held.ocrImage : undefined
    },
    peek(image) {
      return slot && slot.image === image && now() - slot.at <= OCR_COPY_TTL_MS ? slot.ocrImage : undefined
    },
    forget() {
      slot = null
    }
  }
}

/** How long the last capture stays available as context for follow-up questions in the same thread. */
export const CAPTURE_FOLLOW_UP_TTL_MS = 120_000

/** The fields of an ask the follow-up memory reads or fills in. */
export interface CaptureFollowUpRequest {
  mode: string
  prompt: string
  image?: string
  screenContext?: string
  history?: readonly unknown[]
}

export interface CaptureFollowUpDeps {
  /** On-device text of one frame (base64 JPEG), or null when there is no engine or nothing legible. */
  read(image: string): Promise<string | null>
  redact: boolean
  /** Private View: a capture must not be reused while it is on. */
  blocked: boolean
  log(message: string): void
}

/**
 * The last screenshot ask, held in main memory (one slot, two minutes, never on disk, never over IPC) so a follow-up in
 * the same thread ("What does the document on my screen say about revenue?") is answered from what was captured instead
 * of "I can't see your screen". The frame is reduced to its on-device text, redacted like the capture path, and the
 * follow-up carries it as screen context (the model is told to use it only when the question bears on it). A first
 * question (no history), another thread (`forget` on New chat), Private View, and an ask that already has a screen all
 * get nothing.
 */
export function createCaptureFollowUp(opts: { now?: () => number } = {}): {
  record(req: { mode: string; image?: string }, ocrImage?: string): void
  apply(req: CaptureFollowUpRequest, deps: CaptureFollowUpDeps): Promise<boolean>
  forget(): void
} {
  const now = opts.now ?? Date.now
  let slot: { image: string; at: number } | null = null
  return {
    record(req, ocrImage) {
      if (req.mode === 'vision' && req.image) slot = { image: ocrImage ?? req.image, at: now() }
    },
    async apply(req, deps) {
      if (!slot || req.mode !== 'answer' || req.image || req.screenContext || !req.history?.length) return false
      if (deps.blocked || now() - slot.at > CAPTURE_FOLLOW_UP_TTL_MS) {
        slot = null
        return false
      }
      let text: string | null
      try {
        text = await deps.read(slot.image)
      } catch (err) {
        deps.log(`[screen-ocr] follow-up read failed: ${err instanceof Error ? err.name : 'error'}`)
        return false
      }
      if (!text || !text.trim()) return false
      req.screenContext = deps.redact ? redactSecrets(text) : text
      return true
    },
    forget() {
      slot = null
    }
  }
}
