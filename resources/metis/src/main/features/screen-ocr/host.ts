import { app, type NativeImage } from 'electron'
import type { DiagnosticsIdentity } from '../../infra/observability/diagnostics-summary'
import { ocrFrames } from '../../infra/process/ocr-frame-parent'
import { describeOcrEngine, ocrEngineLabel } from '../../../shared/ocr-engine'
import { mainLog } from '../../logger'
import { extractScreenLines, macHelperPresent } from '../../mac-helper'
import { createScreenOcr } from './engine'
import { encodeFrameCopies } from './frame-encode'
import type { FramePrint } from './frame-fingerprint'
import { decodeMainFrame, mainFingerprintBase64, mainNativeOps } from './main-native-image'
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

let mainWinOcr: WinOcrReader | null = null
let mainWinStopWired = false

/**
 * Out-of-process async OCR fallback for main. NEVER load or invoke synchronous Rust ocr-core on
 * Electron's main thread (Thread 0): ocr-core spins nested CFRunLoopRunSpecificWithOptions on the
 * calling thread, which can stall or deadlock AppKit's main runloop.
 */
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

/** Drops cached main-process fallback readers so unit tests run isolated. */
export function resetMainOcrReaderForTests(): void {
  mainWinOcr?.stop()
  mainWinOcr = null
}

function isValidScreenReading(reading: ScreenReading | null | undefined): reading is ScreenReading {
  return Boolean(reading && reading.text.width >= 1 && reading.text.height >= 1)
}

/** Positioned text worth showing. An empty fast pass is not a finished read. */
function readableFlat(reading: ScreenReading | null | undefined): string | null {
  if (!isValidScreenReading(reading)) return null
  const flat = formatScreenText(reading.text, reading.pictures)
  return flat && flat.trim().length > 0 ? flat : null
}

async function mainReadScreen(image: string): Promise<ScreenReading | null> {
  try {
    const text = await mainSystemLines(image)
    if (!text || text.width < 1 || text.height < 1) return null
    return { text, pictures: [] }
  } catch {
    return null
  }
}

/**
 * Detect low-quality / garbled fast-pass OCR (e.g., Apple Vision `fast` mode on dense Retina/4K UI)
 * where most tokens are 1-2 character fragments or symbol soup so we automatically escalate to
 * `accurate` neural OCR instead of handing unreadable text to the AI model.
 */
export function isGarbledOcrText(text: string): boolean {
  const body = text.replace(/^Text visible on the user's screen[^\n]*\n?/i, '').trim()
  if (body.length < 18) return false
  const words = body.split(/\s+/).filter(Boolean)
  if (words.length < 6) return false
  let cleanWords = 0
  let symbolHeavy = 0
  for (const w of words) {
    const letters = (w.match(/[A-Za-zÀ-ÖØ-öø-ÿ0-9]/g) ?? []).length
    const ratio = letters / Math.max(1, w.length)
    if (letters >= 3 && ratio >= 0.7) cleanWords += 1
    if (ratio < 0.4 && w.length >= 2) symbolHeavy += 1
  }
  const cleanRatio = cleanWords / words.length
  const symbolRatio = symbolHeavy / words.length
  return cleanRatio < 0.35 || symbolRatio > 0.35
}

async function readTextWithFallback(image: string): Promise<string | null> {
  // Pixels are decoded here. Rust ocr-core runs only in the utility process, never on this thread.
  const pixels = decodeMainFrame(image)
  let fastFlat: string | null = null
  try {
    const primary = await frames().readLines(image, pixels)
    const flat = readableFlat(primary)
    if (flat && !isGarbledOcrText(flat)) return flat
    fastFlat = flat
  } catch {
    // Fast read failed. Accurate mode and the system helper still get a turn.
  }
  try {
    const text = await frames().readText(image, pixels)
    if (typeof text === 'string' && text.trim().length > 0) return text
  } catch {
    // Accurate read failed. The system helper still gets a turn.
  }
  if (fastFlat) return fastFlat
  return readableFlat(await mainReadScreen(image))
}

async function readLinesWithFallback(image: string): Promise<ScreenReading | null> {
  const pixels = decodeMainFrame(image)
  try {
    const primary = await frames().readLines(image, pixels)
    if (readableFlat(primary)) return primary
  } catch {
    // Fast read failed. Accurate lines and the system helper still get a turn.
  }
  try {
    const accurate = await frames().readAccurate(image, pixels)
    if (readableFlat(accurate)) return accurate
    // Utility-process OCR succeeded and confirmed a blank/text-free frame: return it directly
    // instead of falling through to the 8-17s macOS helper fallback on wallpapers/empty screens.
    if (isValidScreenReading(accurate)) return accurate
  } catch {
    // Accurate read failed. The system helper still gets a turn.
  }
  return mainReadScreen(image)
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
    fingerprint: async (image: string): Promise<FramePrint | null> =>
      ocrCopies.printOf(image) ?? (await frames().fingerprint(image)) ?? mainFingerprintBase64(image),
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
