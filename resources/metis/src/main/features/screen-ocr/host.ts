import { app, nativeImage, type NativeImage } from 'electron'
import type { DiagnosticsIdentity } from '../../infra/observability/diagnostics-summary'
import { ocrFrames } from '../../infra/process/ocr-frame-parent'
import { describeOcrEngine, ocrEngineLabel } from '../../../shared/ocr-engine'
import { mainLog } from '../../logger'
import { extractScreenLines, macHelperPresent } from '../../mac-helper'
import { createScreenOcr } from './engine'
import { encodeFrameCopies, type FrameImageOps } from './frame-encode'
import { fingerprintBitmap, type FramePrint } from './frame-fingerprint'
import { loadOcrNative } from './ocr-native'
import { createOcrRead, RUST_READER_ENABLED, type OcrMode, type OcrReader } from './ocr-read'
import { findPictureRegions, type NormalizedBox } from './picture-regions'
import { createCpuSample } from './read-cadence'
import { createReaderGates } from './reader-gates'
import { formatOcrScreenFallback } from './ocr-screen-summary'
import { askedForScreen, createScreenTextMemory, followUpVerdict, groundScreenAsk } from './screen-ask'
import { formatScreenText, type ScreenReading, type ScreenText } from './screen-layout'
import { activeScreenRing } from './screen-ring'
import { createWinOcrReader, winOcrHelperPresent, type WinOcrReader } from './win-ocr'
import {
  CAPTURE_FOLLOW_UP_TTL_MS,
  createOcrCopyMemory,
  type CaptureFollowUpRequest,
  type VisionFallbackRequest
} from './vision-fallback'

export { screenTerms } from './screen-terms'

const frames = (): ReturnType<typeof ocrFrames> => ocrFrames()

let mainOcrReader: OcrReader | null = null
let mainWinOcr: WinOcrReader | null = null
let mainWinStopWired = false

function hasMainNativeImage(): boolean {
  return Boolean(nativeImage && typeof nativeImage.createFromBuffer === 'function')
}

function decodeMainFrame(image: string): { data: Buffer; width: number; height: number } | null {
  if (!hasMainNativeImage()) return null
  try {
    const img = nativeImage.createFromBuffer(Buffer.from(image, 'base64'))
    if (img.isEmpty()) return null
    const { width, height } = img.getSize()
    if (width < 1 || height < 1) return null
    const data = img.toBitmap()
    if (data.length < width * height * 4) return null
    return { data, width, height }
  } catch {
    return null
  }
}

async function mainSystemLines(image: string): Promise<ScreenText | null> {
  if (process.platform === 'darwin') return extractScreenLines(image)
  if (process.platform === 'win32' && winOcrHelperPresent()) {
    if (!mainWinOcr) {
      mainWinOcr = createWinOcrReader({ log: (message) => mainLog.warn(message) })
      if (!mainWinStopWired && typeof app?.once === 'function') {
        mainWinStopWired = true
        app.once('before-quit', () => mainWinOcr?.stop())
      }
    }
    const result = await mainWinOcr.readLines(image)
    if (!result) return null
    return { width: result.width, height: result.height, lines: result.lines }
  }
  return null
}

function getMainOcrReader(): OcrReader {
  if (!mainOcrReader) {
    mainOcrReader = createOcrRead({
      enabled: RUST_READER_ENABLED && hasMainNativeImage(),
      loadNative: loadOcrNative,
      decode: decodeMainFrame,
      async fallback(image) {
        const text = await mainSystemLines(image)
        if (!text) return null
        return {
          width: text.width,
          height: text.height,
          lines: text.lines.map((line) => ({ ...line, confidence: 1 })),
          engine: 'system',
          cache: 'fallback'
        }
      }
    })
  }
  return mainOcrReader
}

/** Drops cached main-process fallback readers so unit tests run isolated. */
export function resetMainOcrReaderForTests(): void {
  mainWinOcr?.stop()
  mainWinOcr = null
  mainOcrReader = null
}

function hasReadableLines(reading: ScreenReading | null | undefined): reading is ScreenReading {
  return Boolean(
    reading &&
      reading.text.width > 0 &&
      reading.text.height > 0 &&
      reading.text.lines.some((line) => line.text.trim().length > 0)
  )
}

function mainPictureRegions(image: string, text: ScreenText): NormalizedBox[] {
  if (text.width < 1 || text.height < 1) return []
  const frame = decodeMainFrame(image)
  if (!frame) return []
  const boxes = text.lines.map((line) => ({
    x: line.x / text.width,
    y: line.y / text.height,
    w: line.w / text.width,
    h: line.h / text.height
  }))
  return findPictureRegions(frame, boxes)
}

async function mainReadScreen(image: string, mode: OcrMode): Promise<ScreenReading | null> {
  try {
    const reading = await getMainOcrReader().ocrRead(image, mode)
    if (!reading || reading.width < 1 || reading.height < 1) return null
    const text: ScreenText = {
      width: reading.width,
      height: reading.height,
      lines: reading.lines.map((line) => ({ text: line.text, x: line.x, y: line.y, w: line.w, h: line.h }))
    }
    const pictures = mainPictureRegions(image, text)
    return { text, pictures }
  } catch {
    return null
  }
}

async function readTextWithFallback(image: string): Promise<string | null> {
  try {
    const text = await frames().readText(image)
    if (typeof text === 'string' && text.trim().length > 0) return text
  } catch {
    // Fall back to main-process OCR when the utility process is unavailable or errors.
  }
  const fallback = await mainReadScreen(image, 'accurate')
  if (!fallback) return null
  const flat = formatScreenText(fallback.text, fallback.pictures)
  return flat && flat.trim().length > 0 ? flat : null
}

async function readLinesWithFallback(image: string): Promise<ScreenReading | null> {
  let primary: ScreenReading | null = null
  try {
    primary = await frames().readLines(image)
    if (hasReadableLines(primary)) return primary
  } catch {
    // Fall back to main-process OCR when the utility process is unavailable or errors.
  }
  const fallback = await mainReadScreen(image, 'fast')
  return hasReadableLines(fallback) ? fallback : (primary ?? fallback)
}

function currentOcrEngine() {
  const report = frames().engineReport()
  return describeOcrEngine({
    platform: process.platform,
    arch: process.arch,
    active: report.active,
    reason: report.reason
  })
}

/** Settings self-check label. Names the engine that last reported, including a system fallback. */
export function ocrCheckEngine(): string {
  return ocrEngineLabel(currentOcrEngine())
}

/** The process-wide OCR engine. Reads try the frame utility process first, with main-process fallback. */
export const screenOcr = createScreenOcr({
  platform: process.platform,
  helperPresent: macHelperPresent,
  extract: (image) => readTextWithFallback(image),
  extractLines: (image) => readLinesWithFallback(image).then((reading) => reading?.text ?? null),
  windowsHelperPresent: () => winOcrHelperPresent(),
  windowsRead: (image) => readTextWithFallback(image),
  windowsReadLines: (image) => readLinesWithFallback(image).then((reading) => reading?.text ?? null)
})

/**
 * OCR reads a smaller copy first. 1280 px is the upper edge sent to the helper. The helper's own first
 * pass is 960 px, and it only tries 1280 when that pass finds no lines. A 1920 px copy missed the 400 ms
 * budget on this machine.
 */
export const OCR_MAX_EDGE = 1280

/** The optional OCR copy a captured frame carries inside main, plus the luma print used to match the ring. */
export type OcrCopy = { ocrImage?: string; print?: FramePrint | null }

/** The edge a capture's thumbnail should render at: OCR's when an OCR engine will read the frame. */
export function captureMaxEdge(visionMaxEdge: number): number {
  return screenOcr.read ? Math.max(visionMaxEdge, OCR_MAX_EDGE) : visionMaxEdge
}

/** A capture as the window process may receive it: the OCR copy and the print stay in main. */
export function withoutOcrImage<T extends { ocrImage?: string; print?: unknown }>(
  shot: T
): Omit<T, 'ocrImage' | 'print'> {
  const { ocrImage: _ocrImage, print: _print, ...rest } = shot
  return rest
}

function ringLatest(): { text: string; confirmedAt: number; print?: FramePrint | null } | null {
  const snap = activeScreenRing()?.latest()
  if (!snap) return null
  return { text: snap.text, confirmedAt: snap.confirmedAt, print: snap.print }
}

/**
 * One on-device reading of a frame. The helper returns OCR lines and picture regions. Null when there is
 * no OCR engine or it read nothing.
 */
export async function readScreen(shot: { image: string; ocrImage?: string }): Promise<ScreenReading | null> {
  if (!screenOcr.readLines) return null
  return readLinesWithFallback(shot.ocrImage ?? shot.image)
}

const ocrCopies = createOcrCopyMemory()
const screenTextMemory = createScreenTextMemory({ ttlMs: CAPTURE_FOLLOW_UP_TTL_MS })
/** The sharper JPEG is only the input to the next OCR. It is dropped after that read, or after this if no ask comes. */
const COPY_HOLD_MS = 60_000
let releaseTimer: ReturnType<typeof setTimeout> | null = null

function releaseFrame(): void {
  if (releaseTimer) clearTimeout(releaseTimer)
  releaseTimer = null
  ocrCopies.forget()
}

function armRelease(): void {
  if (releaseTimer) clearTimeout(releaseTimer)
  releaseTimer = setTimeout(() => {
    releaseTimer = null
    ocrCopies.forget()
  }, COPY_HOLD_MS)
  releaseTimer.unref?.()
}

const mainNativeOps: FrameImageOps<NativeImage> = {
  size: (img) => img.getSize(),
  resize: (img, width, height) => img.resize({ width, height, quality: 'best' }),
  jpeg: (img, quality) => img.toJPEG(quality),
  printOf: (img) => {
    const small = img.resize({ width: 32, height: 32, quality: 'good' })
    const sz = small.getSize()
    return sz.width >= 1 && sz.height >= 1 ? fingerprintBitmap(small.toBitmap(), sz.width, sz.height) : null
  }
}

function mainFingerprintBase64(image: string): FramePrint | null {
  if (!nativeImage || typeof nativeImage.createFromBuffer !== 'function') return null
  try {
    const img = nativeImage.createFromBuffer(Buffer.from(image, 'base64'))
    if (img.isEmpty()) return null
    return mainNativeOps.printOf(img)
  } catch {
    return null
  }
}

function askDeps(redact: boolean): {
  latest: typeof ringLatest
  redact: boolean
  log: (message: string) => void
  now: () => number
  framePrint: (image: string) => FramePrint | null | Promise<FramePrint | null>
} {
  return {
    latest: ringLatest,
    redact,
    log: (message) => mainLog.warn(message),
    now: () => Date.now(),
    // Reuse the capture-time luma print synchronously when available; fall back to main NativeImage if utility lacks it.
    framePrint: async (image) =>
      ocrCopies.printOf(image) ?? (await frames().fingerprint(image)) ?? mainFingerprintBase64(image)
  }
}

/** The capture and screen-preprocess hooks index.ts wires, in one place so its capture code stays short. */
export const ocrCapture = {
  maxEdge: captureMaxEdge,
  strip: withoutOcrImage,
  /** Resize and fingerprint off the main thread when available, with main NativeImage fallback when utility lacks Skia. */
  encodeFrame: async (
    bitmap: Uint8Array,
    width: number,
    height: number,
    visionMaxEdge: number,
    fallbackImage?: NativeImage
  ): Promise<{
    image: string
    width: number
    height: number
    ocrImage?: string
    print: FramePrint | null
  } | null> => {
    const encoded = await frames().encode(bitmap, width, height, visionMaxEdge)
    if (encoded && encoded.width >= 1 && encoded.height >= 1 && encoded.image) return encoded
    if (!fallbackImage) return encoded
    const copies = encodeFrameCopies(mainNativeOps, fallbackImage, {
      visionMaxEdge,
      ocrMaxEdge: OCR_MAX_EDGE,
      visionQuality: 72,
      ocrQuality: 90
    })
    if (!copies) return null
    return {
      image: copies.vision.image,
      width: copies.vision.width,
      height: copies.vision.height,
      ...(copies.ocr ? { ocrImage: copies.ocr.image } : {}),
      print: copies.print
    }
  },
  /** Holds a fresh frame's OCR copy and luma print until the ask reads it (main-only); returns the frame. */
  remember: <T extends { image: string; ocrImage?: string; print?: FramePrint | null }>(frame: T): T => {
    ocrCopies.remember(frame.image, frame.ocrImage, frame.print)
    armRelease()
    return frame
  },
  /**
   * A screenshot ask is answered from on-device text. The frame is removed here, so no model is sent pixels.
   * Empty text becomes the plain "nothing readable" line. The JPEG is dropped after the read.
   */
  textOnlyAsk: async (req: VisionFallbackRequest, redact: boolean): Promise<boolean> => {
    const ok = await groundScreenAsk(req, {
      ...askDeps(redact),
      read: async (image) => (screenOcr.read ? screenOcr.read(ocrCopies.take(image) ?? image) : null)
    })
    if (ok) screenTextMemory.remember(req.screenContext)
    releaseFrame()
    return ok
  },
  /**
   * Called once per answer/vision ask. A vision ask is grounded in on-device text (the ring when the frame
   * matches and the text is under 3 s old), then the JPEG is dropped. A later question reuses that text.
   */
  followUp: async (
    req: CaptureFollowUpRequest,
    opts: { redact: boolean; blocked: boolean }
  ): Promise<boolean | undefined> => {
    const asked = askedForScreen(req)
    if (opts.blocked) {
      releaseFrame()
      screenTextMemory.forget()
      activeScreenRing()?.clear()
      return followUpVerdict(false, asked)
    }
    if (req.mode === 'vision' && req.image) {
      const ok = await groundScreenAsk(req, {
        ...askDeps(opts.redact),
        read: async (image) => (screenOcr.read ? screenOcr.read(ocrCopies.peek(image) ?? image) : null)
      })
      if (ok) screenTextMemory.remember(req.screenContext)
      releaseFrame()
      return followUpVerdict(ok, asked)
    }
    return followUpVerdict(screenTextMemory.apply(req, opts.redact), asked)
  },
  forget: (): void => {
    releaseFrame()
    screenTextMemory.forget()
  },
  formatFallback: formatOcrScreenFallback,
  /** Spread into screen-preprocess's dependencies next to `extractScreenText: screenOcr.read`. */
  preprocessDeps: {
    readScreen: screenOcr.readLines ? readScreen : undefined,
    fingerprint: (image: string): Promise<FramePrint | null> => frames().fingerprint(image),
    readerGates: createReaderGates(),
    cpuSample: createCpuSample()
  }
}

/** The content-free identity the diagnostics summary reports, including the OCR capability state. */
export function diagnosticsIdentity(): DiagnosticsIdentity {
  return {
    version: app.getVersion(),
    platform: process.platform,
    arch: process.arch,
    ocr: screenOcr.availability(),
    ocrEngine: currentOcrEngine()
  }
}
