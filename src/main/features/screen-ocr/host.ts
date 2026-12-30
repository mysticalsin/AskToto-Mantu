import { app, type NativeImage } from 'electron'
import { cpus, totalmem } from 'node:os'
import { adaptiveDeviceBudget, marketedRamGB } from '../../../shared/device-budget'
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
import {
  askedForScreen,
  createScreenTextMemory,
  followUpVerdict,
  groundScreenAsk,
  PICTURE_UNSEEN_NOTE
} from './screen-ask'
import { NO_SCREEN_TEXT_MESSAGE } from './empty-screen'
import { formatScreenText, type ScreenReading, type ScreenText } from './screen-layout'
import { activeScreenRing } from './screen-ring'
import { shouldEscalateScreenVisual, type VisualEscalationDecision } from './visual-escalation'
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
      if (!mainWinStopWired && typeof app?.on === 'function') {
        mainWinStopWired = true
        app.on('will-quit', () => mainWinOcr?.stop())
      }
    }
    const result = await mainWinOcr.readLines(image)
    if (!result) return null
    return { width: result.width, height: result.height, lines: result.lines }
  }
  return null
}

/** Stops both the metis-ocr-frame utilityProcess and any main-process Windows PowerShell OCR helper on quit. */
export function stopAllOcrHelpers(): void {
  try {
    frames().stop()
  } catch {
    /* utility host may not have been started */
  }
  mainWinOcr?.stop()
  mainWinOcr = null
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

const COMMON_TWO_LETTER_WORDS = new Set([
  'am',
  'an',
  'as',
  'at',
  'au',
  'be',
  'by',
  'ce',
  'de',
  'do',
  'du',
  'en',
  'et',
  'go',
  'he',
  'if',
  'il',
  'in',
  'is',
  'it',
  'je',
  'la',
  'le',
  'ma',
  'me',
  'my',
  'ne',
  'no',
  'of',
  'on',
  'or',
  'ou',
  'sa',
  'se',
  'si',
  'so',
  'ta',
  'to',
  'tu',
  'un',
  'up',
  'us',
  'we'
])

function isOcrCjkOrKanaCode(code: number): boolean {
  return (
    (code >= 0x3040 && code <= 0x30ff) || // Hiragana & Katakana
    (code >= 0x3400 && code <= 0x4dbf) || // CJK Unified Ideographs Ext A
    (code >= 0x4e00 && code <= 0x9fff) || // CJK Unified Ideographs
    (code >= 0xac00 && code <= 0xd7af) || // Hangul Syllables
    (code >= 0x1100 && code <= 0x11ff) || // Hangul Jamo
    (code >= 0x3130 && code <= 0x318f) // Hangul Compatibility Jamo
  )
}

function isOcrLetterCode(code: number): boolean {
  return (
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    (code >= 192 && code <= 214) ||
    (code >= 216 && code <= 246) ||
    (code >= 248 && code <= 0x024f) || // Latin-1 + Latin Extended-A/B (PL/CS/TR/RO/HR)
    (code >= 0x1e00 && code <= 0x1eff) || // Latin Extended Additional (Vietnamese)
    (code >= 0x0370 && code <= 0x03ff) || // Greek
    (code >= 0x0400 && code <= 0x052f) || // Cyrillic
    (code >= 0x0590 && code <= 0x05ff) || // Hebrew
    (code >= 0x0600 && code <= 0x06ff) || // Arabic
    (code >= 0x0900 && code <= 0x097f) || // Devanagari (Hindi)
    (code >= 0x0e00 && code <= 0x0e7f) || // Thai
    isOcrCjkOrKanaCode(code)
  )
}

function ocrGarbleStats(text: string): { total: number; garbled: number; clean: number } {
  const body = text
    .split('\n')
    .filter(
      (line) =>
        !/^Text visible on the user's screen/i.test(line.trim()) &&
        !/^Pictures or charts on screen/i.test(line.trim()) &&
        !/^\[(?:Top bar|Bottom bar|Left sidebar|Main|Right sidebar|Picture or chart)/i.test(line.trim())
    )
    .join(' ')
    .trim()
  if (body.length < 12) return { total: 0, garbled: 0, clean: 0 }
  const words = body.split(/\s+/).filter(Boolean)

  let total = 0
  let cleanWords = 0
  let garbledWords = 0
  for (const w of words) {
    const core = w.replace(/^[("'[{<`.,;:!?#*>|+=/·•—–→←…-]+|[)"'\]}>`.,;:!?#*>|+=/·•—–→←…-]+$/g, '')
    if (!core) continue
    total += 1
    const hasReplacement = core.includes('\uFFFD')
    const isUrlOrPath =
      /^(https?:\/\/|\/|[A-Za-z]:\\)/.test(core) ||
      (core.includes('/') && core.includes('.')) ||
      /^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(core)
    const isCodeIdentifier =
      /^[A-Za-z_$][A-Za-z0-9_$-]*(?:\.[A-Za-z_$][A-Za-z0-9_$-]*)*$/.test(core) &&
      (core.includes('_') || core.includes('.') || core.includes('-') || /^[a-z]+[A-Z][A-Za-z0-9]*$/.test(core))
    const hasDigitInsideLetters = /[A-Za-zÀ-ÖØ-öø-ÿ]\d[A-Za-zÀ-ÖØ-öø-ÿ]/.test(core)
    const hasSymbolInsideWord = /[A-Za-z0-9À-ÖØ-öø-ÿ][£&¥§|~^`\\][A-Za-z0-9À-ÖØ-öø-ÿ]/.test(core)

    // Single-pass char-code count avoids allocating two regex match arrays per word on dense IDE frames,
    // and recognizes all 72-language scripts (Latin Extended, CJK, Hangul, Arabic, Cyrillic, Greek, Hebrew, Indic, Thai).
    let letters = 0
    let cjkLetters = 0
    let alnum = 0
    for (let i = 0; i < core.length; i += 1) {
      const code = core.charCodeAt(i)
      if (isOcrLetterCode(code)) {
        letters += 1
        alnum += 1
        if (isOcrCjkOrKanaCode(code)) cjkLetters += 1
      } else if (code >= 48 && code <= 57) {
        alnum += 1
      }
    }
    const alnumRatio = alnum / Math.max(1, core.length)
    const letterRatio = letters / Math.max(1, core.length)
    const isSymbolSoup = alnum === 0 || (alnumRatio < 0.4 && core.length >= 2)

    if (
      hasReplacement ||
      (!isUrlOrPath && !isCodeIdentifier && (hasDigitInsideLetters || hasSymbolInsideWord)) ||
      isSymbolSoup
    ) {
      garbledWords += 1
      continue
    }

    const isCleanWord = (letters >= 3 || (cjkLetters >= 2 && letters >= 2)) && letterRatio >= 0.8
    const isCommonTwoLetter = core.length === 2 && COMMON_TWO_LETTER_WORDS.has(core.toLowerCase())
    const isCleanNumberOrCode =
      /^[$€£¥+-]?\d[\d,.:/%-]*[A-Za-z%]?$/.test(core) ||
      /^[A-Z]{1,4}\d{1,4}(?:\.\d+)?[A-Za-z%]?$/.test(core) ||
      /^0x[0-9a-fA-F]+$/.test(core)
    if (isCleanWord || isCommonTwoLetter || isCleanNumberOrCode || isUrlOrPath || isCodeIdentifier) {
      cleanWords += 1
    }
  }
  return { total, garbled: garbledWords, clean: cleanWords }
}

/**
 * Detect low-quality / garbled fast-pass OCR (e.g., Apple Vision `fast` mode on dense dark-mode
 * Retina/4K UIs) where tokens have replacement glyphs, embedded digits/symbols inside words
 * (`rt8ilyR8vqnue`, `BNPP£ilb&8`), or symbol soup, so we escalate to `accurate` neural OCR.
 * Preserves legitimate code, punctuation, URLs, JSON, and numeric tables without false positives.
 */
export function isGarbledOcrText(text: string): boolean {
  const { total, garbled, clean } = ocrGarbleStats(text)
  if (total < 4) return false
  const garbleRatio = garbled / total
  const cleanRatio = clean / total
  return (garbled >= 2 && garbleRatio >= 0.15) || (total >= 6 && garbled >= 1 && cleanRatio < 0.35)
}

/** True when a fast-mode reading missed text (left as picture boxes) or produced garbled glyphs. */
function readingNeedsAccurateOcr(reading: ScreenReading | null | undefined): boolean {
  if (!isValidScreenReading(reading)) return true
  const rawText = reading.text.lines
    .map((line) => line.text.trim())
    .filter(Boolean)
    .join(' ')
  if (!rawText) return true
  if (rawText.length < 40 && reading.pictures.length > 0) return true
  return isGarbledOcrText(rawText)
}

/** True on Windows when the utility host is serving (or cold-starting into) PowerShell WinRT OCR (JPEG-only, single-pass). */
function isWinSystemOcrOnly(): boolean {
  if (process.platform !== 'win32') return false
  const active = frames().engineReport().active
  return active === 'system' || (active === 'unset' && winOcrHelperPresent())
}

async function readTextWithFallback(image: string): Promise<string | null> {
  // Pixels are decoded here only when the utility process can actually use them (never for
  // JPEG-only Windows PowerShell WinRT OCR, avoiding ~9 MB main-thread decode + IPC clone stalls).
  // Rust ocr-core runs only in the utility process, never on this thread.
  const winSystemOnly = isWinSystemOcrOnly()
  const pixels = winSystemOnly ? null : decodeMainFrame(image)
  let accurateCandidate: string | null = null
  try {
    const accurateText = await frames().readText(image, pixels)
    if (typeof accurateText === 'string' && accurateText.trim().length > 0) {
      if (winSystemOnly || !isGarbledOcrText(accurateText)) return accurateText
      accurateCandidate = accurateText
    }
  } catch {
    // Accurate read failed or timed out. Fast mode and system helper still get a turn.
  }
  if (!winSystemOnly) {
    try {
      const primary = await frames().readLines(image, pixels)
      const flat = readableFlat(primary)
      if (flat) {
        if (!accurateCandidate) return flat
        // Never downgrade an accurate read to a worse fast read: prefer whichever has lower garble rate.
        const acc = ocrGarbleStats(accurateCandidate)
        const fst = ocrGarbleStats(flat)
        const accRate = acc.total > 0 ? acc.garbled / acc.total : 0
        const fstRate = fst.total > 0 ? fst.garbled / fst.total : 1
        return fstRate < accRate && !isGarbledOcrText(flat) ? flat : accurateCandidate
      }
    } catch {
      // Fast read failed. The system helper still gets a turn.
    }
  }
  if (accurateCandidate) return accurateCandidate
  return readableFlat(await mainReadScreen(image))
}

async function readLinesWithFallback(image: string): Promise<ScreenReading | null> {
  const winSystemOnly = isWinSystemOcrOnly()
  const pixels = winSystemOnly ? null : decodeMainFrame(image)
  let fastPrimary: ScreenReading | null = null
  try {
    const primary = await frames().readLines(image, pixels)
    if (readableFlat(primary)) {
      if (winSystemOnly || !readingNeedsAccurateOcr(primary)) return primary
      fastPrimary = primary
    } else if (winSystemOnly && isValidScreenReading(primary)) {
      // Windows WinRT OCR has one recognition pass: a valid blank frame does not need a second
      // identical readAccurate pass or a duplicate main-process PowerShell helper.
      return primary
    }
  } catch {
    // Fast read failed. Accurate lines and the system helper still get a turn.
  }
  if (!winSystemOnly) {
    try {
      const accurate = await frames().readAccurate(image, pixels)
      if (readableFlat(accurate)) return accurate
      if (fastPrimary) return fastPrimary
      // Utility-process OCR succeeded and confirmed a blank/text-free frame: return it directly
      // instead of falling through to the 8-17s macOS helper fallback on wallpapers/empty screens.
      if (isValidScreenReading(accurate)) return accurate
    } catch {
      // Accurate read failed. The system helper still gets a turn.
    }
  }
  if (fastPrimary) return fastPrimary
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
 * The long edge an OCR capture is taken at, from this machine's budget. A smaller screen is captured as it is;
 * scaling a larger one down costs small text first.
 */
export const OCR_MAX_EDGE = adaptiveDeviceBudget(cpus().length, marketedRamGB(totalmem())).ocrInteractiveEdge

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
  /** True once the utility process reports it lacks Electron `nativeImage`, avoiding throwaway 9 MB toBitmap() copies. */
  prefersMainEncode: (): boolean => frames().canEncode?.() === false,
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
    const utilityCanEncode = frames().canEncode?.() !== false
    if (utilityCanEncode && bitmap.length > 0) {
      const encoded = await frames().encode(bitmap, width, height, visionMaxEdge)
      if (encoded && encoded.width >= 1 && encoded.height >= 1 && encoded.image) return encoded
    }
    if (!fallbackImage) return null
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
   * Step-2 verdict: would a picture have helped (chart, photo, too little text)? The settings copy and
   * `ProviderDef.vision` promise that no model gets pixels, so none are attached; for a chart or picture the
   * model is told it has the words only.
   */
  escalateVisual: (
    _rawImage: string | undefined,
    req: { prompt: string; screenContext?: string; visionImage?: string }
  ): VisualEscalationDecision => {
    const ocrText = typeof req.screenContext === 'string' ? req.screenContext : ''
    const decision = shouldEscalateScreenVisual({
      ocrText,
      prompt: req.prompt,
      garbled: isGarbledOcrText(ocrText)
    })
    const unseen = decision.reason === 'visual-prompt' || decision.reason === 'chart-or-picture-regions'
    const read = ocrText.trim() !== '' && ocrText !== NO_SCREEN_TEXT_MESSAGE
    if (decision.escalate && unseen && read && !ocrText.includes(PICTURE_UNSEEN_NOTE)) {
      req.screenContext = `${ocrText}\n\n${PICTURE_UNSEEN_NOTE}`
      screenTextMemory.annotate(ocrText, PICTURE_UNSEEN_NOTE)
    }
    return decision
  },
  /**
   * Called once per answer/vision ask. A vision ask is grounded in on-device text (the ring when the frame
   * matches and the text is under 3 s old), then the JPEG is dropped. A later question reuses that text.
   */
  followUp: async (
    req: CaptureFollowUpRequest,
    opts: { settings: { redactSensitive: boolean; screenAsk: boolean }; blocked: boolean }
  ): Promise<boolean | undefined> => {
    const asked = askedForScreen(req)
    const redact = opts.settings.redactSensitive
    // Screen access off forgets the earlier capture's text. The background reader has its own switch and keeps its ring.
    if (opts.blocked || !opts.settings.screenAsk) {
      releaseFrame()
      screenTextMemory.forget()
      if (opts.blocked) activeScreenRing()?.clear()
      return followUpVerdict(false, asked)
    }
    if (req.mode === 'vision' && req.image) {
      const ok = await groundScreenAsk(req, {
        ...askDeps(redact),
        read: async (image) => (screenOcr.read ? screenOcr.read(ocrCopies.peek(image) ?? image) : null)
      })
      if (ok) screenTextMemory.remember(req.screenContext)
      releaseFrame()
      return followUpVerdict(ok, asked)
    }
    return followUpVerdict(screenTextMemory.apply(req, redact), asked)
  },
  forget: (): void => {
    releaseFrame()
    screenTextMemory.forget()
  },
  /** The words shown to the person when no model answers: the note above is for a model, not for them. */
  formatFallback: (text: string, prompt: string): string =>
    formatOcrScreenFallback(text.replace(PICTURE_UNSEEN_NOTE, '').trim(), prompt),
  /** Releases the OCR utility process when idle/hidden; the next screen read starts it lazily. */
  rest: (): void => frames().rest(),
  /** Spread into screen-preprocess's dependencies next to `extractScreenText: screenOcr.read`. */
  preprocessDeps: (localSpeechMeeting: () => boolean, appHidden?: () => boolean) => ({
    readScreen: screenOcr.readLines ? readScreen : undefined,
    fingerprint: async (image: string): Promise<FramePrint | null> =>
      ocrCopies.printOf(image) ?? (await frames().fingerprint(image)) ?? mainFingerprintBase64(image),
    readerGates: createReaderGates(undefined, undefined, undefined, localSpeechMeeting),
    cpuSample: createCpuSample(),
    ...(appHidden ? { appHidden } : {}),
    onPausedHidden: (): void => frames().rest()
  })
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
