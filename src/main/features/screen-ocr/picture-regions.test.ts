import { describe, expect, it } from 'vitest'
import { MAX_PICTURES, findPictureRegions, type Bitmap, type NormalizedBox } from './picture-regions'

const W = 1280
const H = 720

/** A white frame; `paint` sets single pixels (BGRA). */
function frame(): Bitmap & { paint(x: number, y: number, rgb: [number, number, number]): void } {
  const data = new Uint8Array(W * H * 4).fill(255)
  return {
    data,
    width: W,
    height: H,
    paint(x, y, [r, g, b]) {
      const i = (y * W + x) * 4
      data[i] = b
      data[i + 1] = g
      data[i + 2] = r
    }
  }
}

/** Deterministic noise, like a photo or a dense chart, over a pixel rectangle. */
function noise(f: ReturnType<typeof frame>, x0: number, y0: number, w: number, h: number): void {
  let seed = 7
  const next = (): number => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff
    return seed % 256
  }
  for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) f.paint(x, y, [next(), next(), next()])
}

function fill(f: ReturnType<typeof frame>, x0: number, y0: number, w: number, h: number, rgb: [number, number, number]) {
  for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) f.paint(x, y, rgb)
}

const near = (a: number, b: number, tolerance = 0.03): boolean => Math.abs(a - b) <= tolerance

describe('picture regions', () => {
  it('finds nothing on a flat frame', () => {
    expect(findPictureRegions(frame(), [])).toEqual([])
  })

  it('finds a photo-like area and boxes it closely', () => {
    const f = frame()
    noise(f, 640, 160, 400, 300)
    const regions = findPictureRegions(f, [])
    expect(regions).toHaveLength(1)
    const [r] = regions
    expect(near(r.x, 640 / W) && near(r.y, 160 / H) && near(r.w, 400 / W) && near(r.h, 300 / H)).toBe(true)
  })

  it('never calls text a picture: OCR boxes mask their area', () => {
    const f = frame()
    noise(f, 100, 100, 500, 300)
    const text: NormalizedBox[] = [{ x: 100 / W, y: 100 / H, w: 500 / W, h: 300 / H }]
    expect(findPictureRegions(f, text)).toEqual([])
  })

  it('ignores flat coloured panels (a sidebar or a title bar is interface, not a picture)', () => {
    const f = frame()
    fill(f, 0, 0, 300, 720, [98, 100, 167])
    fill(f, 300, 0, 980, 60, [30, 30, 30])
    expect(findPictureRegions(f, [])).toEqual([])
  })

  it('drops icon-sized busy spots', () => {
    const f = frame()
    noise(f, 50, 50, 40, 40)
    noise(f, 1200, 600, 48, 48)
    expect(findPictureRegions(f, [])).toEqual([])
  })

  it('returns at most MAX_PICTURES, largest first', () => {
    const f = frame()
    noise(f, 20, 20, 200, 150)
    noise(f, 300, 20, 260, 200)
    noise(f, 640, 20, 300, 250)
    noise(f, 20, 400, 220, 180)
    noise(f, 1000, 400, 240, 280)
    const regions = findPictureRegions(f, [])
    expect(regions).toHaveLength(MAX_PICTURES)
    const areas = regions.map((r) => r.w * r.h)
    expect([...areas].sort((a, b) => b - a)).toEqual(areas)
  })

  it('refuses a malformed bitmap instead of reading past it', () => {
    expect(findPictureRegions({ data: new Uint8Array(10), width: W, height: H }, [])).toEqual([])
  })
})
