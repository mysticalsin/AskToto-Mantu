import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import sharp from 'sharp'
import { paintFullFrameSample } from '../../src/test-helpers/ocr-full-sample'
import { loadOcrNative, type OcrNativeModule } from '../../src/main/features/screen-ocr/ocr-native'
import {
  OCR_CHANGED_REGION_P95_MS,
  OCR_FULL_FRAME_P95_MS,
  OCR_REGRESSION_FACTOR,
  judgeOcrSpeed,
  nearestRankP95,
  readLoad5
} from './budget'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..')
const FIXTURES = join(ROOT, 'native/ocr-core/fixtures')
const ON_ARM = process.platform === 'darwin' && process.arch === 'arm64'

function judge(changed: number, full: number, load5: number | null) {
  return judgeOcrSpeed({ changedP95Ms: changed, fullP95Ms: full, load5 })
}

describe('OCR speed budget', () => {
  it('fails a 2x regression against the recorded M154 p95 and keeps the nearest-rank rule', () => {
    expect(OCR_CHANGED_REGION_P95_MS).toBe(38.6)
    expect(OCR_FULL_FRAME_P95_MS).toBe(159.4)
    expect(OCR_REGRESSION_FACTOR).toBe(2)
    const changedLimit = OCR_CHANGED_REGION_P95_MS * 2
    const fullLimit = OCR_FULL_FRAME_P95_MS * 2
    expect(judge(changedLimit, fullLimit, 4).verdict).toBe('pass')
    expect(judge(changedLimit + 0.1, fullLimit, 4).reason).toContain('changed-region')
    expect(judge(changedLimit, fullLimit + 0.1, 4).reason).toContain('full-frame')
    expect(judge(1, 1, 20).verdict).toBe('pass')
    expect(judge(10_000, 10_000, 20.1).verdict).toBe('skip')
    expect(judge(1, 1, null).reason).toBe('load unread')
    expect(judge(Number.NaN, 1, 1).reason).toContain('changed-region')
    expect(judge(1, -1, 1).reason).toContain('full-frame')
    expect(judge(1, Number.POSITIVE_INFINITY, 1).verdict).toBe('fail')
    expect(nearestRankP95([])).toBeNull()
    expect(nearestRankP95([1, Number.NaN])).toBeNull()
    expect(nearestRankP95([5, 1, 4, 2, 3])).toBe(5)
    expect(nearestRankP95([4, 1, 3, 2])).toBe(4)
  })

  it('times the Rust reader on a quiet arm64 Mac and skips the ceiling when load5 is over 20', async () => {
    if (!ON_ARM) {
      expect(loadOcrNative()).toBeNull()
      expect(judge(77.3, 1, 1).verdict).toBe('fail')
      return
    }
    const native = loadOcrNative()
    expect(native, 'the on-device OCR addon is not loaded').not.toBeNull()
    const reader = native as OcrNativeModule
    let load5: number | null
    try {
      load5 = readLoad5()
    } catch {
      load5 = null
    }
    if (load5 == null) {
      expect(judge(OCR_CHANGED_REGION_P95_MS, OCR_FULL_FRAME_P95_MS, null).reason).toBe('load unread')
      return
    }
    if (load5 > 20) {
      expect(judge(10_000, 10_000, load5).verdict).toBe('skip')
      return
    }
    const base = await pixels(readFileSync(join(FIXTURES, 'speed-base.png')))
    const next = await pixels(readFileSync(join(FIXTURES, 'speed-next.png')))
    await read(reader, base, 'fast')
    const changed: number[] = []
    for (let sample = 0; sample < 8; sample++) {
      const frame = sample % 2 === 0 ? next : base
      const started = performance.now()
      const result = await read(reader, frame, 'fast')
      changed.push(performance.now() - started)
      expect(['tiles', 'hit']).toContain(result.cache)
    }
    const full: number[] = []
    for (let sample = 0; sample < 4; sample++) {
      const frame = Buffer.from(base.data)
      paintFullFrameSample(frame, base.width, base.height, sample + 1)
      const started = performance.now()
      const result = await read(reader, { data: frame, width: base.width, height: base.height }, 'fast')
      full.push(performance.now() - started)
      expect(result.cache).toBe('full')
    }
    const changedP95 = nearestRankP95(changed)
    const fullP95 = nearestRankP95(full)
    expect(changedP95).not.toBeNull()
    expect(fullP95).not.toBeNull()
    const verdict = judge(changedP95 as number, fullP95 as number, load5)
    expect(verdict.verdict, verdict.reason).toBe('pass')
  }, 120_000)
})

async function pixels(png: Buffer): Promise<{ data: Buffer; width: number; height: number }> {
  const decoded = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  const data = Buffer.alloc(decoded.data.length)
  for (let index = 0; index < decoded.data.length; index += 4) {
    data[index] = decoded.data[index + 2]
    data[index + 1] = decoded.data[index + 1]
    data[index + 2] = decoded.data[index]
    data[index + 3] = 255
  }
  return { data, width: decoded.info.width, height: decoded.info.height }
}

function read(
  reader: OcrNativeModule,
  frame: { data: Buffer; width: number; height: number },
  mode: string
): Promise<{ cache: string }> {
  const raw = reader.ocrRead(frame.data, frame.width, frame.height, mode)
  return Promise.resolve(raw).then((result) => ({ cache: result.cache }))
}
