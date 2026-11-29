/**
 * vision-fallback.ts: a screenshot ask for a provider that cannot read images (the Claude Code and Codex CLIs, text-only
 * models, most Dust agents) is answered from what the on-device OCR read off the frame instead of failing.
 *
 * The frame itself is never sent anywhere. The text is main-assembled screen context, redacted like the ambient screen
 * path when redaction is on, wrapped by the same untrusted-data guard as every other screen context, and lives only in
 * this one request: nothing here stores it, and it is never logged. When OCR reads nothing (no engine, empty screen,
 * helper down) the request is left exactly as it was, so the existing failover and "can't read screenshots" paths run.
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
  /** Set only by an explicit screen ask. A typed question leaves it unset. */
  wantsScreenContext?: boolean
}

