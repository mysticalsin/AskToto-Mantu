import { app, nativeImage, type NativeImage } from 'electron'
import type { DiagnosticsIdentity } from '../../infra/observability/diagnostics-summary'
import { mainLog } from '../../logger'
import { extractScreenLines, extractScreenText, macHelperPresent } from '../../mac-helper'
import { createScreenOcr } from './engine'
import { createOcrReadCache } from './ocr-cache'
import { findPictureRegions, type Bitmap, type NormalizedBox } from './picture-regions'
import type { ScreenReading } from './screen-layout'
import { createWinOcrReader, winOcrHelperPresent } from './win-ocr'
import {
  answerFromScreenText,
  createCaptureFollowUp,
  createOcrCopyMemory,
  groundScreenshotAsk,
  type CaptureFollowUpRequest,
  type ScreenGrounding,
  type VisionFallbackRequest
} from './vision-fallback'

// Windows only, and only when the helper script shipped: an engine that can never read must not count as OCR, or
// screen-preprocess would capture on every window switch for nothing. The helper itself starts on the first read.
const winOcr =
  process.platform === 'win32' && winOcrHelperPresent() ? createWinOcrReader({ log: (m) => mainLog.info(m) }) : null

/** The process-wide OCR engine selection: macOS Vision via the mac helper, Windows' built-in OCR on Windows. */
export const screenOcr = createScreenOcr({
  platform: process.platform,
  helperPresent: macHelperPresent,
  extract: extractScreenText,
  extractLines: extractScreenLines,
  windowsHelperPresent: () => winOcrHelperPresent(),
  windowsRead: winOcr ? (imageB64) => winOcr.read(imageB64) : undefined,
  windowsReadLines: winOcr ? (imageB64) => winOcr.readLines(imageB64) : undefined
})

/**
 * The screen grab stays at the vision size. A second 1920 lanczos JPEG on every capture kept the GPU and the
 * main process busy even when nothing asked for text. OCR reads the frame it is given, and a region that is
 * already larger is capped here. 'good' is the resize; 'best' is lanczos and is not worth it on this path.
 */
export const OCR_MAX_EDGE = 1920
const OCR_JPEG_QUALITY = 90
/** Picture crops sent to the on-device vision model: enough for a chart's labels, small enough to stay quick. */
const CROP_MAX_EDGE = 768

/** The optional OCR copy a captured frame carries inside main. */
export type OcrCopy = { ocrImage?: string }

/** The edge a capture's thumbnail should render at: OCR's when an OCR engine will read the frame. */
export function captureMaxEdge(visionMaxEdge: number): number {
  return visionMaxEdge
}

/**
 * The OCR copy of a captured frame (base64 JPEG), or undefined when no OCR engine reads frames here or the frame is
 * no larger than the vision copy anyway. It stays in the main process: see withoutOcrImage.
 */
export function ocrCopyOf(img: NativeImage, visionMaxEdge: number): string | undefined {
  if (!screenOcr.read) return undefined
  const { width, height } = img.getSize()
  const edge = Math.max(width, height)
  if (edge <= visionMaxEdge) return undefined
  const scale = Math.min(1, OCR_MAX_EDGE / edge)
  const size = { width: Math.round(width * scale), height: Math.round(height * scale) }
  const copy = scale < 1 ? img.resize({ ...size, quality: 'good' }) : img
  return copy.toJPEG(OCR_JPEG_QUALITY).toString('base64')
}

/** A capture as the window process may receive it: the OCR copy is main-only and never crosses IPC. */
export function withoutOcrImage<T extends { ocrImage?: string }>(shot: T): Omit<T, 'ocrImage'> {
  const { ocrImage: _ocrImage, ...rest } = shot
  return rest
}

function decode(imageB64: string): NativeImage | null {
  const img = nativeImage.createFromBuffer(Buffer.from(imageB64, 'base64'))
  return img.isEmpty() ? null : img
}

function bitmapOf(imageB64: string): Bitmap | null {
  const img = decode(imageB64)
  if (!img) return null
  const { width, height } = img.getSize()
  return { data: img.toBitmap(), width, height }
}

/**
 * One on-device reading of a frame: OCR lines from the sharper copy, and picture regions found in the vision copy
 * with the OCR text masked out. Null when there is no OCR engine or it read nothing.
 */
export async function readScreen(shot: { image: string; ocrImage?: string }): Promise<ScreenReading | null> {
  const readLines = screenOcr.readLines
  if (!readLines) return null
  const text = await lineReads.read(shot.ocrImage ?? shot.image, (frame) => readLines(frame))
  if (!text || !(text.width > 0 && text.height > 0)) return null
  const boxes = text.lines.map((l) => ({
    x: l.x / text.width,
    y: l.y / text.height,
    w: l.w / text.width,
    h: l.h / text.height
  }))
  let pictures: NormalizedBox[] = []
  try {
    const bitmap = bitmapOf(shot.image)
    if (bitmap) pictures = findPictureRegions(bitmap, boxes)
  } catch (e) {
    mainLog.warn('[screen-ocr] picture regions skipped:', e instanceof Error ? e.message : String(e))
  }
  return { text, pictures }
}

/** A region of a frame as a base64 JPEG for the on-device vision model, or null when it is too small to describe. */
export function cropImage(imageB64: string, box: NormalizedBox): string | null {
  const img = decode(imageB64)
  if (!img) return null
  const { width, height } = img.getSize()
  const x = Math.max(0, Math.floor(box.x * width))
  const y = Math.max(0, Math.floor(box.y * height))
  const w = Math.min(width - x, Math.ceil(box.w * width))
  const h = Math.min(height - y, Math.ceil(box.h * height))
  if (w < 16 || h < 16) return null
  let crop = img.crop({ x, y, width: w, height: h })
  const edge = Math.max(w, h)
  if (edge > CROP_MAX_EDGE) {
    const scale = CROP_MAX_EDGE / edge
    crop = crop.resize({ width: Math.round(w * scale), height: Math.round(h * scale), quality: 'good' })
  }
  return crop.toJPEG(85).toString('base64')
}

const ocrCopies = createOcrCopyMemory()
const captureFollowUp = createCaptureFollowUp()
const textReads = createOcrReadCache<string>()
const lineReads = createOcrReadCache<ScreenReading['text']>()

function readText(image: string): Promise<string | null> {
  if (!screenOcr.read) return Promise.resolve(null)
  return textReads.read(image, (frame) => screenOcr.read!(frame))
}

/** The capture and screen-preprocess hooks index.ts wires, in one place so its capture code stays short. */
export const ocrCapture = {
  maxEdge: captureMaxEdge,
  copyOf: ocrCopyOf,
  strip: withoutOcrImage,
  /** Holds a fresh frame's OCR copy in memory for the screenshot ask that follows it (main-only); returns the frame. */
  remember: <T extends { image: string; ocrImage?: string }>(frame: T): T => {
    ocrCopies.remember(frame.image, frame.ocrImage)
    return frame
  },
  /**
   * A screenshot ask whose provider cannot read images: rewrites it into an answer grounded in the on-device OCR text of
   * the frame, and returns true. False (nothing readable, no OCR engine here) leaves the ask untouched.
   */
  textOnlyAsk: (req: VisionFallbackRequest, redact: boolean): Promise<boolean> =>
    answerFromScreenText(req, {
      read: async (image) => readText(ocrCopies.take(image) ?? image),
      redact,
      log: (m) => mainLog.warn(m)
    }),
  /**
   * Every screenshot ask: on-device OCR text becomes the screen context, and the frame is dropped.
   * No reader, or a read that finds nothing, also drops the frame so it cannot be sent to a model.
   */
  groundAsk: (req: VisionFallbackRequest, redact: boolean): Promise<ScreenGrounding> =>
    groundScreenshotAsk(req, {
      hasReader: !!screenOcr.read,
      read: async (image) => readText(ocrCopies.take(image) ?? image),
      redact,
      log: (m) => mainLog.warn(m)
    }),
  /**
   * Called once per answer/vision ask: remembers a screenshot ask's frame for two minutes, and grounds a follow-up in the
   * same thread in the last capture's on-device text (so it never answers "I can't see your screen"). Returns whether the
   * ask now carries screen context. Private View blocks it; `forget` (New chat) drops it.
   */
  followUp: async (req: CaptureFollowUpRequest, opts: { redact: boolean; blocked: boolean }): Promise<boolean> => {
    if (opts.blocked) captureFollowUp.forget()
    else if (req.image) captureFollowUp.record(req, ocrCopies.peek(req.image))
    return captureFollowUp.apply(req, {
      read: (image) => readText(image),
      redact: opts.redact,
      blocked: opts.blocked,
      log: (m) => mainLog.warn(m)
    })
  },
  forget: (): void => captureFollowUp.forget(),
  /** Spread into screen-preprocess's dependencies next to `extractScreenText: screenOcr.read`. */
  preprocessDeps: { readScreen: screenOcr.readLines ? readScreen : undefined, cropImage }
}

/** The content-free identity the diagnostics summary reports, including the OCR capability state. */
export function diagnosticsIdentity(): DiagnosticsIdentity {
  return {
    version: app.getVersion(),
    platform: process.platform,
    arch: process.arch,
    ocr: screenOcr.availability()
  }
}
