import { describe, expect, it } from 'vitest'
import { paintFullFrameSample } from '../../../test-helpers/ocr-full-sample'
import { loadOcrNative, type OcrNativeModule } from './ocr-native'

function loaded(): OcrNativeModule | null {
  const native = loadOcrNative()
  if (process.platform !== 'darwin' || process.arch !== 'arm64') {
    expect(native).toBeNull()
    return null
  }
  expect(native, 'the on-device OCR addon is not loaded').not.toBeNull()
  return native as OcrNativeModule
}

function blank(width: number, height: number, fill = 255): Buffer {
  return Buffer.alloc(width * height * 4, fill)
}

describe('on-device OCR tile cache', () => {
  it('loads the addon from the OCR resources directory', () => {
    const native = loaded()
    if (!native) return
    expect(native.engineKind()).toBe('vision')
  })

  it('hashes 64 tiles and a sampled pixel change touches only that tile', () => {
    const native = loaded()
    if (!native) return
    const width = 80
    const height = 80
    const pixels = blank(width, height)
    const first = native.tileHashes(pixels, width, height)
    expect(first).toHaveLength(64)
    expect(new Set(first).size).toBe(1)
    pixels[0] = 0
    const second = native.tileHashes(pixels, width, height)
    expect(native.diffTileHashes(first, second)).toEqual([0])
    expect(native.tileHashes(pixels, width, height)).toEqual(second)
  })

  it('plans a padded crop for one tile, reuse when nothing changed, and full when most tiles change', () => {
    const native = loaded()
    if (!native) return
    const same = Array.from({ length: 64 }, () => 'aa')
    expect(native.planTiles(same, same, 80, 80)).toEqual({ kind: 'reuse', tiles: [], x: 0, y: 0, w: 0, h: 0 })
    const one = [...same]
    one[0] = 'bb'
    const crop = native.planTiles(same, one, 80, 80)
    expect(crop.kind).toBe('crop')
    expect(crop.tiles).toEqual([0])
    expect(crop.w).toBeGreaterThan(0)
    expect(crop.h).toBeGreaterThan(0)
    expect(crop.x).toBe(0)
    expect(crop.y).toBe(0)
    expect(crop.w).toBeLessThan(80)
    const many = same.map((hash, index) => (index < 60 ? `c${index}` : hash))
    expect(native.planTiles(same, many, 80, 80).kind).toBe('full')
  })

  it('treats a short, empty, or mismatched hash list as a full read', () => {
    const native = loaded()
    if (!native) return
    expect(native.planTiles([], [], 8, 8).kind).toBe('full')
    expect(native.planTiles(['aa'], ['aa', 'bb'], 8, 8).kind).toBe('full')
    // A short list is not "nothing changed". An empty diff would skip the read.
    expect(native.diffTileHashes([], [])).toHaveLength(64)
    expect(native.diffTileHashes(['aa'], ['bb'])).toHaveLength(64)
    expect(native.tileHashes(Buffer.alloc(0), 0, 0)).toEqual([])
    expect(native.tileHashes(Buffer.alloc(8), 4, 4)).toEqual([])
  })

  it('remembers tile text until the oldest key is evicted', () => {
    const native = loaded()
    if (!native) return
    native.resetTileCache()
    for (let i = 0; i < 32; i++) native.rememberTile(`k${i}`, `v${i}`)
    expect(native.recallTile('k0')).toBe('v0')
    expect(native.recallTile('missing')).toBeNull()
    native.rememberTile('k32', 'v32')
    expect(native.recallTile('k0')).toBeNull()
    expect(native.recallTile('k1')).toBe('v1')
    expect(native.recallTile('k32')).toBe('v32')
    native.rememberTile('k1', 'fresh')
    expect(native.recallTile('k1')).toBe('fresh')
  })

  it('does not grow the scratch buffer across same-size frames', () => {
    const native = loaded()
    if (!native) return
    const pixels = blank(160, 120, 20)
    native.ocrRead(pixels, 160, 120, 'fast')
    const afterWarm = native.bufferBytes()
    native.ocrRead(pixels, 160, 120, 'fast')
    native.ocrRead(pixels, 160, 120, 'accurate')
    expect(native.bufferBytes()).toBe(afterWarm)
  }, 60_000)

  it('keeps a full-width 80 px band on 1440p as a crop', () => {
    const native = loaded()
    if (!native) return
    const width = 2560
    const height = 1440
    const base = blank(width, height)
    const frame = Buffer.from(base)
    const y0 = 200
    for (let y = y0; y < y0 + 80; y++) frame.fill(0, y * width * 4, (y + 1) * width * 4)
    const plan = native.planTiles(
      native.tileHashes(base, width, height),
      native.tileHashes(frame, width, height),
      width,
      height
    )
    expect(plan.kind).toBe('crop')
    expect(plan.w).toBe(width)
    expect(plan.y).toBe(0)
    expect(plan.h).toBe(540)
  })

  it('plans a full read when every tile sample changes', () => {
    const native = loaded()
    if (!native) return
    const width = 2560
    const height = 1440
    const base = blank(width, height)
    const first = Buffer.from(base)
    const second = Buffer.from(base)
    paintFullFrameSample(first, width, height, 1)
    paintFullFrameSample(second, width, height, 2)
    const baseHashes = native.tileHashes(base, width, height)
    const firstHashes = native.tileHashes(first, width, height)
    const secondHashes = native.tileHashes(second, width, height)
    expect(native.planTiles(baseHashes, firstHashes, width, height).kind).toBe('full')
    expect(native.planTiles(firstHashes, secondHashes, width, height).kind).toBe('full')
  })

  it('does not paint a buffer that is shorter than the frame', () => {
    const frame = Buffer.alloc(16, 7)
    paintFullFrameSample(frame, 2560, 1440, 1)
    expect(frame.equals(Buffer.alloc(16, 7))).toBe(true)
  })
})
