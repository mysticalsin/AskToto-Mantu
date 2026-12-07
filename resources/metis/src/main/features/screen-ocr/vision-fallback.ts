/**
 * vision-fallback.ts: on-device OCR memory for a screen ask.
 * screen-ask.ts grounds the model and drops the pixels. An empty read becomes the canned line there.
 * This file only remembers the sharper OCR copy and the follow-up window. Nothing here is logged
 * or written to disk, and no frame is sent to a model.
 */

import type { FramePrint } from './frame-fingerprint'

/** The fields of an ask the screen path reads or rewrites. */
export interface VisionFallbackRequest {
  mode: string
  prompt: string
  image?: string
  screenContext?: string
}

/** What a screenshot ask with no typed question is sent as (the same default the vision prompt uses). */
export const DEFAULT_SCREEN_PROMPT = 'What is on my screen right now? Help me with it.'

const OCR_COPY_TTL_MS = 60_000

/**
 * The sharper OCR copy of the most recent capture, held in memory so the ask that follows that capture reads the better
 * frame. One slot, matched to the exact vision frame, handed out once, dropped after a minute. Main-only: it never
 * crosses IPC and is never written to disk.
 */
export function createOcrCopyMemory(opts: { now?: () => number } = {}): {
  remember(image: string, ocrImage: string | undefined, print?: FramePrint | null): void
  take(image: string): string | undefined
  /** The held copy for this frame without handing it out (the follow-up memory keeps its own). */
  peek(image: string): string | undefined
  /** The luma print computed at capture time, so a screen ask matches the ring without re-decoding the JPEG. */
  printOf(image: string): FramePrint | undefined
  forget(): void
} {
  const now = opts.now ?? Date.now
  let slot: { image: string; ocrImage?: string; print?: FramePrint; at: number } | null = null
  return {
    remember(image, ocrImage, print) {
      const validPrint = print && print.tiles.length > 0 ? print : undefined
      slot =
        ocrImage || validPrint
          ? { image, ...(ocrImage ? { ocrImage } : {}), ...(validPrint ? { print: validPrint } : {}), at: now() }
          : null
    },
    take(image) {
      if (!slot || slot.image !== image) return undefined
      const held = slot
      const ocrImage = held.ocrImage
      held.ocrImage = undefined
      if (!held.print) slot = null
      return now() - held.at <= OCR_COPY_TTL_MS ? ocrImage : undefined
    },
    peek(image) {
      return slot && slot.image === image && now() - slot.at <= OCR_COPY_TTL_MS ? slot.ocrImage : undefined
    },
    printOf(image) {
      return slot && slot.image === image && now() - slot.at <= OCR_COPY_TTL_MS ? slot.print : undefined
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
