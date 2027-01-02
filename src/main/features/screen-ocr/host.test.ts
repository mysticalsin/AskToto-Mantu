import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OcrNativeModule } from './ocr-read'
import type { ScreenReading, ScreenText } from './screen-layout'

// host.ts creates `screenOcr` at import time using `process.platform`. Pin darwin before importing
// `./host` so the macOS helper fallback assertions run deterministically on Linux and Windows CI too.
const realPlatform = vi.hoisted(() => {
  const prev = process.platform
  Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true })
  return prev
})

const mocks = vi.hoisted(() => ({
  readText: vi.fn<(image: string, pixels?: unknown) => Promise<string | null>>(),
  readLines: vi.fn<(image: string, pixels?: unknown) => Promise<ScreenReading | null>>(),
  readAccurate: vi.fn<(image: string, pixels?: unknown) => Promise<ScreenReading | null>>(),
  extractScreenLines: vi.fn<(image: string) => Promise<ScreenText | null>>(),
  loadOcrNative: vi.fn<() => OcrNativeModule | null>(),
  winOcrHelperPresent: vi.fn<() => boolean>(() => false),
  winReadLines: vi.fn(),
  winStop: vi.fn(),
  createFromBuffer: vi.fn(),
  encode: vi.fn(async () => null),
  canEncode: vi.fn(() => true),
  engineReport: vi.fn(() => ({ active: 'system' as 'rust' | 'system' | 'unset', reason: 'load' as string | null }))
}))

vi.mock('electron', () => ({
  app: {
    getVersion: () => '2.20.0',
    once: vi.fn()
  },
  nativeImage: {
    createFromBuffer: mocks.createFromBuffer
  },
  powerMonitor: {
    on: vi.fn(),
    isOnBatteryPower: () => false
  }
}))

vi.mock('../../logger', () => ({
  mainLog: { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
}))

vi.mock('../../infra/process/ocr-frame-parent', () => ({
  ocrFrames: () => ({
    fingerprint: vi.fn(async () => null),
    encode: mocks.encode,
    readText: mocks.readText,
    readLines: mocks.readLines,
    readAccurate: mocks.readAccurate,
    lastEngine: () => mocks.engineReport().active,
    engineReport: () => mocks.engineReport(),
    canEncode: () => mocks.canEncode(),
    rest: vi.fn(),
    stop: vi.fn()
  })
}))

vi.mock('../../mac-helper', () => ({
  macHelperPresent: () => true,
  extractScreenLines: mocks.extractScreenLines
}))

vi.mock('./ocr-native', () => ({
  loadOcrNative: mocks.loadOcrNative
}))

vi.mock('./win-ocr', () => ({
  winOcrHelperPresent: mocks.winOcrHelperPresent,
  createWinOcrReader: () => ({
    read: vi.fn(async () => null),
    readLines: mocks.winReadLines,
    stop: mocks.winStop
  })
}))

import { isGarbledOcrText, ocrCapture, readScreen, resetMainOcrReaderForTests, screenOcr } from './host'
import { PICTURE_UNSEEN_NOTE } from './screen-ask'

const SAMPLE_LINES: ScreenText = {
  width: 1280,
  height: 720,
  lines: [
    { text: 'Quarterly Revenue Review Q4 Dashboard Summary', x: 40, y: 40, w: 620, h: 28 },
    { text: 'All enterprise accounts remain on track for renewal targets.', x: 40, y: 90, w: 720, h: 20 }
  ]
}

const SAMPLE_IMAGE = Buffer.from('fake-jpeg-bytes').toString('base64')

describe('screen-ocr host stability and async-only fallback', () => {
  beforeEach(() => {
    resetMainOcrReaderForTests()
    mocks.readText.mockReset().mockResolvedValue(null)
    mocks.readLines.mockReset()
    mocks.readAccurate.mockReset().mockResolvedValue(null)
    mocks.extractScreenLines.mockReset()
    mocks.loadOcrNative.mockReset().mockReturnValue(null)
    mocks.winOcrHelperPresent.mockReset().mockReturnValue(false)
    mocks.winReadLines.mockReset().mockResolvedValue(null)
    mocks.winStop.mockReset()
    mocks.encode.mockReset().mockResolvedValue(null)
    mocks.canEncode.mockReset().mockReturnValue(true)
    mocks.engineReport.mockReset().mockReturnValue({ active: 'system', reason: 'load' })
    mocks.createFromBuffer.mockReset().mockReturnValue({
      isEmpty: () => true,
      getSize: () => ({ width: 0, height: 0 }),
      toBitmap: () => Buffer.alloc(0)
    })
  })

  afterEach(() => {
    resetMainOcrReaderForTests()
  })

  afterAll(() => {
    Object.defineProperty(process, 'platform', { value: realPlatform, configurable: true })
  })

  it('uses utility-process readLines directly when readable lines are returned', async () => {
    const primary: ScreenReading = { text: SAMPLE_LINES, pictures: [] }
    mocks.readLines.mockResolvedValue(primary)

    const result = await readScreen({ image: SAMPLE_IMAGE })
    expect(result).toEqual(primary)
    expect(mocks.extractScreenLines).not.toHaveBeenCalled()
    expect(mocks.loadOcrNative).not.toHaveBeenCalled()
  })

  it('tries accurate mode and the system helper when fast mode returns no readable text', async () => {
    const emptyValid: ScreenReading = {
      text: { width: 1280, height: 720, lines: [] },
      pictures: []
    }
    const accurate: ScreenReading = { text: SAMPLE_LINES, pictures: [] }
    mocks.readLines.mockResolvedValue(emptyValid)
    mocks.readAccurate.mockResolvedValueOnce(accurate)

    const structured = await readScreen({ image: SAMPLE_IMAGE })
    expect(structured).toEqual(accurate)
    expect(mocks.readAccurate).toHaveBeenCalledTimes(1)
    expect(mocks.extractScreenLines).not.toHaveBeenCalled()
    expect(mocks.loadOcrNative).not.toHaveBeenCalled()

    mocks.readAccurate.mockReset().mockResolvedValue(null)
    mocks.readText.mockResolvedValueOnce(null)
    mocks.extractScreenLines.mockResolvedValue(SAMPLE_LINES)
    if (!screenOcr.read) return
    const flat = await screenOcr.read(SAMPLE_IMAGE)
    expect(flat).toContain('Quarterly Revenue Review Q4 Dashboard Summary')
    expect(mocks.readText).toHaveBeenCalledTimes(1)
    expect(mocks.extractScreenLines).toHaveBeenCalledWith(SAMPLE_IMAGE)
    expect(mocks.loadOcrNative).not.toHaveBeenCalled()
  })

  it('uses an accurate flat read without calling the system helper when fast text is empty', async () => {
    mocks.readLines.mockResolvedValue({
      text: { width: 1280, height: 720, lines: [] },
      pictures: []
    })
    const accurateText =
      "Text visible on the user's screen (on-device OCR). Quarterly revenue review notes for the board meeting."
    mocks.readText.mockResolvedValue(accurateText)
    if (!screenOcr.read) return
    const flat = await screenOcr.read(SAMPLE_IMAGE)
    expect(flat).toBe(accurateText)
    expect(mocks.readText).toHaveBeenCalledTimes(1)
    expect(mocks.extractScreenLines).not.toHaveBeenCalled()
    expect(mocks.loadOcrNative).not.toHaveBeenCalled()
  })

  it('forwards main-decoded pixels to the utility process and never calls Rust on this thread', async () => {
    const data = Buffer.alloc(2 * 2 * 4, 7)
    mocks.createFromBuffer.mockReturnValue({
      isEmpty: () => false,
      getSize: () => ({ width: 2, height: 2 }),
      toBitmap: () => data
    })
    mocks.readLines.mockResolvedValue({ text: SAMPLE_LINES, pictures: [] })
    await readScreen({ image: SAMPLE_IMAGE })
    const pixels = mocks.readLines.mock.calls[0]?.[1] as { data?: Uint8Array; width?: number; height?: number }
    expect(pixels?.width).toBe(2)
    expect(pixels?.height).toBe(2)
    expect(pixels?.data).toBeInstanceOf(Uint8Array)
    expect(pixels?.data?.length).toBe(16)
    expect(mocks.loadOcrNative).not.toHaveBeenCalled()
  })

  it('falls back to out-of-process async helper when frames().readLines returns null', async () => {
    mocks.readLines.mockResolvedValue(null)
    mocks.extractScreenLines.mockResolvedValue(SAMPLE_LINES)

    const result = await readScreen({ image: SAMPLE_IMAGE })
    expect(result).not.toBeNull()
    expect(result?.text.lines.map((l) => l.text)).toEqual(SAMPLE_LINES.lines.map((l) => l.text))
    if (process.platform === 'darwin') {
      expect(mocks.extractScreenLines).toHaveBeenCalledWith(SAMPLE_IMAGE)
    }
    expect(mocks.loadOcrNative).not.toHaveBeenCalled()
  })

  it('falls back to out-of-process async helper when frames().readLines rejects', async () => {
    mocks.readLines.mockRejectedValue(new Error('ocr-read-unavailable'))
    mocks.extractScreenLines.mockResolvedValue(SAMPLE_LINES)

    const result = await readScreen({ image: SAMPLE_IMAGE })
    expect(result?.text.lines).toHaveLength(2)
    expect(mocks.loadOcrNative).not.toHaveBeenCalled()
  })

  it('falls back to out-of-process async helper for screenOcr.read when utility process returns null or rejects', async () => {
    mocks.readLines.mockResolvedValueOnce(null).mockRejectedValueOnce(new Error('utility-down'))
    mocks.readText.mockResolvedValue(null)
    mocks.extractScreenLines.mockResolvedValue(SAMPLE_LINES)

    if (!screenOcr.read) return
    const first = await screenOcr.read(SAMPLE_IMAGE)
    expect(first).toContain('Quarterly Revenue Review Q4 Dashboard Summary')

    const second = await screenOcr.read(SAMPLE_IMAGE)
    expect(second).toContain('All enterprise accounts remain on track')
    expect(mocks.loadOcrNative).not.toHaveBeenCalled()
  })

  it('NEVER loads or invokes synchronous Rust ocr-core on the Electron main thread (prevents CFRunLoop main-thread hang)', async () => {
    mocks.readLines.mockResolvedValue(null)
    mocks.extractScreenLines.mockResolvedValue(SAMPLE_LINES)
    const ocrRead = vi.fn()
    mocks.loadOcrNative.mockReturnValue({
      ocrRead,
      tileHashes: vi.fn(() => []),
      diffTileHashes: vi.fn(() => []),
      planTiles: vi.fn(() => ({ kind: 'full', tiles: [], x: 0, y: 0, w: 0, h: 0 })),
      rememberTile: vi.fn(),
      recallTile: vi.fn(() => null),
      resetTileCache: vi.fn(),
      bufferBytes: vi.fn(() => 0),
      engineKind: vi.fn(() => 'vision')
    })

    const result = await readScreen({ image: SAMPLE_IMAGE })
    expect(ocrRead).not.toHaveBeenCalled()
    expect(mocks.loadOcrNative).not.toHaveBeenCalled()
    expect(result?.text.lines).toHaveLength(2)
  })

  it('escalates both flat and structured reads to accurate neural OCR when fast mode returns garbled dark-Retina text or misses text behind picture boxes', async () => {
    const realFastGarbage =
      'rt8ilyR8vqnueRew8w- Q4 Ent\uFFFDpri\uFFFD PIp8lineS\uFFFD\uFFFDrn\uFFFDry Accllunt. BNPP£ilb&8 | D8&1so. EUR4.2M | StsBe. Fin£lNoB0t\uFFFDt\uFFFDn'
    expect(isGarbledOcrText('a | ; # ! x . ~ % ^ & * q r s t u v w')).toBe(true)
    expect(isGarbledOcrText(realFastGarbage)).toBe(true)
    expect(isGarbledOcrText('Quarterly Revenue Review Q4 Dashboard Summary for Mantu. Deal EUR 4.2M.')).toBe(false)
    expect(isGarbledOcrText('See https://github.com/mantu/metis for Q4 roadmap and v2 release notes')).toBe(false)

    // Even with 4 picture boxes that inject clean boilerplate into formatScreenText, raw OCR lines still escalate!
    const fourPictures = [
      { x: 0.05, y: 0.1, w: 0.4, h: 0.35 },
      { x: 0.5, y: 0.1, w: 0.4, h: 0.35 },
      { x: 0.05, y: 0.5, w: 0.4, h: 0.35 },
      { x: 0.5, y: 0.5, w: 0.4, h: 0.35 }
    ]
    const garbledReading: ScreenReading = {
      text: {
        width: 1280,
        height: 831,
        lines: [{ text: realFastGarbage, x: 40, y: 40, w: 800, h: 16 }]
      },
      pictures: fourPictures
    }
    mocks.readLines.mockResolvedValue(garbledReading)

    const crisp = "Text visible on the user's screen (on-device OCR). Q4 Board Deck: EUR 42M pipeline."
    mocks.readText.mockResolvedValue(crisp)
    if (!screenOcr.read) return
    const out = await screenOcr.read(SAMPLE_IMAGE)
    expect(out).toBe(crisp)
    expect(mocks.readText).toHaveBeenCalledTimes(1)
    // Interactive screenOcr.read tries accurate neural OCR FIRST — never even calls fast readLines when accurate succeeds!
    expect(mocks.readLines).not.toHaveBeenCalled()

    // Structured readScreen (ambient ring) must ALSO escalate so scrambled fast text is never cached!
    const accurateReading: ScreenReading = { text: SAMPLE_LINES, pictures: [] }
    mocks.readAccurate.mockResolvedValueOnce(accurateReading)
    const structured = await readScreen({ image: SAMPLE_IMAGE })
    expect(structured).toEqual(accurateReading)
    expect(mocks.readAccurate).toHaveBeenCalledTimes(1)

    // Sparse text (< 40 chars) paired with picture regions also escalates to accurate OCR
    mocks.readLines.mockResolvedValueOnce({
      text: { width: 1280, height: 831, lines: [{ text: 'File Edit View', x: 10, y: 5, w: 120, h: 14 }] },
      pictures: fourPictures
    })
    mocks.readAccurate.mockResolvedValueOnce(accurateReading)
    const sparseEscalated = await readScreen({ image: SAMPLE_IMAGE })
    expect(sparseEscalated).toEqual(accurateReading)
    expect(mocks.readAccurate).toHaveBeenCalledTimes(2)
  })

  it('does not misclassify code, JSON, or punctuation-heavy screens as garbled OCR', () => {
    const codeSnippet = '// comment · item # 1. Feed stdin | a => b -> c :: { "ok": true, "ms": 11.5 } --flag foo_bar'
    expect(isGarbledOcrText(codeSnippet)).toBe(false)
    const tableSnippet = '| Q1 · Q2 • Q3 — Q4 | +14.2% | $42,000 | 0xFF |'
    expect(isGarbledOcrText(tableSnippet)).toBe(false)
  })

  it('on win32 system OCR (MFB-8735419E), skips main-thread 9MB bitmap decode/IPC and duplicate readAccurate pass', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
    try {
      const blankFrame: ScreenReading = {
        text: { width: 960, height: 600, lines: [] },
        pictures: []
      }
      mocks.readLines.mockResolvedValue(blankFrame)
      mocks.canEncode.mockReturnValue(false)

      expect(ocrCapture.prefersMainEncode()).toBe(true)
      const encoded = await ocrCapture.encodeFrame(new Uint8Array(0), 960, 600, 960)
      expect(encoded).toBeNull()
      expect(mocks.encode).not.toHaveBeenCalled()

      const reading = await readScreen({ image: SAMPLE_IMAGE })
      expect(reading).toEqual(blankFrame)
      // Must NOT decode JPEG to BGRA on main when Windows PowerShell OCR only consumes JPEG
      expect(mocks.createFromBuffer).not.toHaveBeenCalled()
      expect(mocks.readLines).toHaveBeenCalledWith(SAMPLE_IMAGE, null)
      // Must NOT run a redundant second readAccurate pass or spawn a duplicate main PowerShell helper
      expect(mocks.readAccurate).not.toHaveBeenCalled()
      expect(mocks.winReadLines).not.toHaveBeenCalled()

      // Cold-start frame 0 (engine active === 'unset' while win-ocr helper is present) also skips 9 MB decode
      mocks.engineReport.mockReturnValue({ active: 'unset', reason: null })
      mocks.winOcrHelperPresent.mockReturnValue(true)
      mocks.readLines.mockResolvedValueOnce(blankFrame)
      const coldReading = await readScreen({ image: SAMPLE_IMAGE })
      expect(coldReading).toEqual(blankFrame)
      expect(mocks.createFromBuffer).not.toHaveBeenCalled()
      expect(mocks.readAccurate).not.toHaveBeenCalled()
    } finally {
      Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true })
    }
  })
})

describe('a screen ask sends text only', () => {
  it.each(['what does this chart show?', 'help me'])('attaches no picture for %s', (prompt) => {
    const req: { prompt: string; screenContext?: string; visionImage?: string } = { prompt, screenContext: 'Q3' }
    ocrCapture.escalateVisual('QUJD', req)
    expect(req.visionImage).toBeUndefined()
  })
})

describe('a screen whose picture was not sent', () => {
  const invoice = 'Quarterly revenue by region\nNorth 120\nSouth 80\nEast 95\nWest 60\nTotal 355 thousand, up 4 percent'

  it('says so when the question is about the chart', () => {
    const req = { prompt: 'what does this chart show?', screenContext: invoice }
    ocrCapture.escalateVisual('QUJD', req)
    expect(req.screenContext).toBe(`${invoice}\n\n${PICTURE_UNSEEN_NOTE}`)
    ocrCapture.escalateVisual('QUJD', req)
    expect(req.screenContext.split(PICTURE_UNSEEN_NOTE)).toHaveLength(2)
    expect(ocrCapture.formatFallback(req.screenContext, req.prompt)).not.toContain(PICTURE_UNSEEN_NOTE)
  })

  it.each([
    ['an ordinary text screen', invoice.repeat(8)],
    ['a short text screen', 'Q3'],
    ['a screen with nothing readable', '']
  ])('adds nothing to %s', (_name, screenContext) => {
    const req = { prompt: 'help me', screenContext }
    ocrCapture.escalateVisual('QUJD', req)
    expect(req.screenContext).toBe(screenContext)
  })
})

describe('a follow-up while screen access is off', () => {
  it('gets no text from an earlier capture, and does not get it back later', async () => {
    mocks.readText.mockReset().mockResolvedValue('Budget 2027 draft')
    const capture = { mode: 'vision', prompt: 'help me', image: 'QUJD' }
    await ocrCapture.textOnlyAsk(capture, false)
    const followUp = async (screenAsk: boolean): Promise<string | undefined> => {
      const req: { mode: string; prompt: string; history: unknown[]; screenContext?: string } = {
        mode: 'answer',
        prompt: 'and the total?',
        history: [{}]
      }
      await ocrCapture.followUp(req, { settings: { redactSensitive: false, screenAsk }, blocked: false })
      return req.screenContext
    }
    expect(await followUp(true)).toContain('Budget 2027 draft')
    expect(await followUp(false)).toBeUndefined()
    expect(await followUp(true)).toBeUndefined()
  })
})
