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

describe('screen-ocr host dual-path fallback', () => {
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

  it('falls back to main-process OCR when frames().readLines returns null', async () => {
    mocks.readLines.mockResolvedValue(null)
    mocks.extractScreenLines.mockResolvedValue(SAMPLE_LINES)

    const result = await readScreen({ image: SAMPLE_IMAGE })
    expect(result).not.toBeNull()
    expect(result?.text.lines.map((l) => l.text)).toEqual(SAMPLE_LINES.lines.map((l) => l.text))
    if (process.platform === 'darwin') {
      expect(mocks.extractScreenLines).toHaveBeenCalledWith(SAMPLE_IMAGE)
    }
  })

  it('falls back to main-process OCR when frames().readLines rejects', async () => {
    mocks.readLines.mockRejectedValue(new Error('ocr-read-unavailable'))
    mocks.extractScreenLines.mockResolvedValue(SAMPLE_LINES)

    const result = await readScreen({ image: SAMPLE_IMAGE })
    expect(result?.text.lines).toHaveLength(2)
  })

  it('falls back to main-process OCR for screenOcr.read when frames().readText returns null or whitespace', async () => {
    mocks.readText.mockResolvedValueOnce(null).mockResolvedValueOnce('   \n  ')
    mocks.extractScreenLines.mockResolvedValue(SAMPLE_LINES)

    if (!screenOcr.read) return
    const first = await screenOcr.read(SAMPLE_IMAGE)
    expect(first).toContain('Quarterly Revenue Review Q4 Dashboard Summary')

    const second = await screenOcr.read(SAMPLE_IMAGE)
    expect(second).toContain('All enterprise accounts remain on track')
  })

  it('falls back to main-process OCR for screenOcr.read when frames().readText rejects', async () => {
    mocks.readText.mockRejectedValue(new Error('ocr-read-unavailable'))
    mocks.extractScreenLines.mockResolvedValue(SAMPLE_LINES)

    if (!screenOcr.read) return
    const text = await screenOcr.read(SAMPLE_IMAGE)
    expect(text).toContain('Quarterly Revenue Review Q4 Dashboard Summary')
  })

  it('uses main-process Rust ocr-core when native addon loads and utility process returns null', async () => {
    mocks.readLines.mockResolvedValue(null)
    const width = 4
    const height = 4
    const bitmap = Buffer.alloc(width * height * 4, 255)
    mocks.createFromBuffer.mockReturnValue({
      isEmpty: () => false,
      getSize: () => ({ width, height }),
      toBitmap: () => bitmap
    })
    const ocrRead = vi.fn(async () => ({
      ok: true,
      code: 'ok',
      width,
      height,
      lines: [
        {
          text: 'Rust native main-process OCR fallback line with plenty of text',
          x: 0,
          y: 0,
          w: 4,
          h: 2,
          confidence: 0.98
        }
      ],
      cache: 'full',
      engine: 'rust'
    }))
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
    expect(ocrRead).toHaveBeenCalledTimes(1)
    expect(result?.text.lines[0]?.text).toBe('Rust native main-process OCR fallback line with plenty of text')
    expect(mocks.extractScreenLines).not.toHaveBeenCalled()
  })
})
