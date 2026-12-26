import { describe, expect, it } from 'vitest'
import { changedRegion, fingerprintBitmap, fnv1a, tilesChanged } from './frame-fingerprint'

function fill(width: number, height: number, luma: number): Uint8Array {
  const data = new Uint8Array(width * height * 4)
  for (let i = 0; i < data.length; i += 4) {
    data[i] = luma
    data[i + 1] = luma
    data[i + 2] = luma
    data[i + 3] = 255
  }
  return data
}

function paint(data: Uint8Array, width: number, x0: number, y0: number, x1: number, y1: number, luma: number): void {
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = (y * width + x) * 4
      data[i] = luma
      data[i + 1] = luma
      data[i + 2] = luma
    }
  }
}

describe('frame fingerprint', () => {
  it('hashes the same frame to the same value and ignores an unchanged frame', () => {
    const frame = fill(32, 32, 180)
    const first = fingerprintBitmap(frame, 32, 32)
    const second = fingerprintBitmap(frame.slice(), 32, 32)
    expect(tilesChanged(first, second)).toEqual([])
    expect(changedRegion([])).toBeNull()
  })

  it('flags only the tiles whose pixels changed, and a one-pixel blink is not a change', () => {
    const before = fill(32, 32, 180)
    const blink = before.slice()
    blink[0] = 0
    expect(tilesChanged(fingerprintBitmap(before, 32, 32), fingerprintBitmap(blink, 32, 32))).toEqual([])

    const after = before.slice()
    paint(after, 32, 0, 0, 8, 8, 20)
    paint(after, 32, 0, 0, 4, 4, 220)
    const tiles = tilesChanged(fingerprintBitmap(before, 32, 32), fingerprintBitmap(after, 32, 32))
    expect(tiles).toContain(0)
    expect(tiles).not.toContain(15)
    const region = changedRegion(tiles)
    expect(region).not.toBeNull()
    expect(region!.w).toBeLessThanOrEqual(0.5)
    expect(region!.h).toBeLessThanOrEqual(0.5)
    expect(region!.w * region!.h).toBeLessThan(0.5)
  })

  it('treats a wide change as the whole frame so the reader makes one pass', () => {
    expect(changedRegion([0, 1, 2, 3, 4, 5, 6, 7, 8])).toEqual({ x: 0, y: 0, w: 1, h: 1 })
  })

  it('keeps the exact-hash shortcut stable', () => {
    expect(fnv1a('frame-a')).toBe(fnv1a('frame-a'))
    expect(fnv1a('frame-a')).not.toBe(fnv1a('frame-b'))
  })
})
