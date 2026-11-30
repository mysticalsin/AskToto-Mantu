import { describe, expect, it } from 'vitest'
import { createFrameDecodeMemo, encodeFrameCopies, type FrameImageOps } from './frame-encode'

interface FakeImage {
  width: number
  height: number
}

function fakeOps() {
  const calls = { resize: [] as string[], jpeg: [] as string[], print: [] as string[] }
  const ops: FrameImageOps<FakeImage> = {
    size: (img) => ({ width: img.width, height: img.height }),
    resize: (img, width, height) => {
      calls.resize.push(`${img.width}x${img.height}->${width}x${height}`)
      return { width, height }
    },
    jpeg: (img, quality) => {
      calls.jpeg.push(`${img.width}x${img.height}@${quality}`)
      return new Uint8Array([quality, img.width % 256])
    },
    printOf: (img) => {
      calls.print.push(`${img.width}x${img.height}`)
      return { tiles: [{ bits: 1n, level: 1 }] }
    }
  }
  return { ops, calls }
}

const OPTS = { visionMaxEdge: 1280, ocrMaxEdge: 1280, visionQuality: 72, ocrQuality: 90 }

describe('encodeFrameCopies', () => {
  it('a frame already at the capture edge is not resized and has no second OCR copy', () => {
    const { ops, calls } = fakeOps()
    const out = encodeFrameCopies(ops, { width: 1280, height: 720 }, OPTS)
    expect(calls.resize).toEqual([])
    expect(calls.jpeg).toEqual(['1280x720@72'])
    expect(out?.ocr).toBeNull()
    expect(out?.vision).toMatchObject({ width: 1280, height: 720 })
    expect(out?.print).toEqual({ tiles: [{ bits: 1n, level: 1 }] })
  })

  it('a 5K frame is resampled once, then both copies and the print come from that smaller copy', () => {
    const { ops, calls } = fakeOps()
    const out = encodeFrameCopies(ops, { width: 5120, height: 2880 }, OPTS)
    // Before: two full-resolution resamples (vision and OCR) plus a print taken from all 14.7 MP.
    expect(calls.resize).toEqual(['5120x2880->1280x720'])
    expect(calls.jpeg).toEqual(['1280x720@72', '1280x720@90'])
    expect(calls.print).toEqual(['1280x720'])
    expect(out?.vision).toMatchObject({ width: 1280, height: 720 })
    expect(out?.ocr).toMatchObject({ width: 1280, height: 720 })
  })

  it('different vision and OCR edges resample each edge once, and the print uses the smaller copy', () => {
    const { ops, calls } = fakeOps()
    encodeFrameCopies(ops, { width: 3840, height: 2160 }, { ...OPTS, visionMaxEdge: 960 })
    expect(calls.resize).toEqual(['3840x2160->960x540', '3840x2160->1280x720'])
    expect(calls.print).toEqual(['960x540'])
  })

  it('an empty frame or an empty encode is null', () => {
    const { ops } = fakeOps()
    expect(encodeFrameCopies(ops, { width: 0, height: 0 }, OPTS)).toBeNull()
    const empty: FrameImageOps<FakeImage> = { ...ops, jpeg: () => new Uint8Array() }
    expect(encodeFrameCopies(empty, { width: 800, height: 600 }, OPTS)).toBeNull()
  })
})

describe('createFrameDecodeMemo', () => {
  it('decodes one frame once however many readers ask for it', () => {
    let decodes = 0
    const memo = createFrameDecodeMemo((image) => {
      decodes += 1
      return { image }
    })
    const image = `${'A'.repeat(200_000)}B`
    expect(memo.get(image)).toEqual({ image })
    expect(memo.get(image)).toBe(memo.get(image))
    expect(decodes).toBe(1)
  })

  it('a new frame replaces the held one, and clear drops it', () => {
    let decodes = 0
    const memo = createFrameDecodeMemo((image) => {
      decodes += 1
      return image ? { image } : null
    })
    memo.get('one')
    memo.get('two')
    memo.get('two')
    expect(decodes).toBe(2)
    memo.clear()
    memo.get('two')
    expect(decodes).toBe(3)
    expect(memo.get('')).toBeNull()
  })

  it('a thrown decode is not cached', () => {
    let fail = true
    const memo = createFrameDecodeMemo((image) => {
      if (fail) throw new Error('bad jpeg')
      return { image }
    })
    expect(() => memo.get('x')).toThrow('bad jpeg')
    fail = false
    expect(memo.get('x')).toEqual({ image: 'x' })
  })
})
