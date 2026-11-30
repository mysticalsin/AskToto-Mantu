import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OcrNativeModule } from './ocr-read'
import type { ScreenReading, ScreenText } from './screen-layout'

const mocks = vi.hoisted(() => ({
  readText: vi.fn<(image: string) => Promise<string | null>>(),
  readLines: vi.fn<(image: string) => Promise<ScreenReading | null>>(),
  extractScreenLines: vi.fn<(image: string) => Promise<ScreenText | null>>(),
  loadOcrNative: vi.fn<() => OcrNativeModule | null>(),
  winOcrHelperPresent: vi.fn<() => boolean>(() => false),
  winReadLines: vi.fn(),
  winStop: vi.fn(),
  createFromBuffer: vi.fn()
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
    encode: vi.fn(async () => null),
    readText: mocks.readText,
    readLines: mocks.readLines,
    lastEngine: () => 'system' as const,
    engineReport: () => ({ active: 'system' as const, reason: 'load' }),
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

import { readScreen, resetMainOcrReaderForTests, screenOcr } from './host'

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
    mocks.readText.mockReset()
    mocks.readLines.mockReset()
    mocks.extractScreenLines.mockReset()
    mocks.loadOcrNative.mockReset().mockReturnValue(null)
    mocks.winOcrHelperPresent.mockReset().mockReturnValue(false)
    mocks.winReadLines.mockReset().mockResolvedValue(null)
    mocks.winStop.mockReset()
    mocks.createFromBuffer.mockReset().mockReturnValue({
      isEmpty: () => true,
      getSize: () => ({ width: 0, height: 0 }),
      toBitmap: () => Buffer.alloc(0)
    })
  })

  afterEach(() => {
    resetMainOcrReaderForTests()
  })

  it('uses utility-process readLines directly when readable lines are returned', async () => {
    const primary: ScreenReading = { text: SAMPLE_LINES, pictures: [] }
    mocks.readLines.mockResolvedValue(primary)

    const result = await readScreen({ image: SAMPLE_IMAGE })
    expect(result).toEqual(primary)
    expect(mocks.extractScreenLines).not.toHaveBeenCalled()
    expect(mocks.loadOcrNative).not.toHaveBeenCalled()
  })

  it('does NOT run main-process OCR again when utility-process readLines succeeds with 0 text lines (wallpaper/blank)', async () => {
    const emptyValid: ScreenReading = {
      text: { width: 1280, height: 720, lines: [] },
      pictures: []
    }
    mocks.readLines.mockResolvedValue(emptyValid)
    mocks.extractScreenLines.mockResolvedValue(SAMPLE_LINES)

    const result = await readScreen({ image: SAMPLE_IMAGE })
    expect(result).toEqual(emptyValid)
    expect(mocks.extractScreenLines).not.toHaveBeenCalled()
    expect(mocks.loadOcrNative).not.toHaveBeenCalled()

    if (screenOcr.read) {
      const flat = await screenOcr.read(SAMPLE_IMAGE)
      expect(flat).toBeNull()
      expect(mocks.extractScreenLines).not.toHaveBeenCalled()
      expect(mocks.loadOcrNative).not.toHaveBeenCalled()
    }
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
})
