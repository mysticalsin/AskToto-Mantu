import { describe, expect, it, vi } from 'vitest'
import { hasReadableScreenText, selectReadableDisplayCapture } from './multi-display-fallback'

describe('hasReadableScreenText', () => {
  it('rejects null, empty, whitespace, and 1-2 character wallpaper noise', () => {
    expect(hasReadableScreenText(null)).toBe(false)
    expect(hasReadableScreenText(undefined)).toBe(false)
    expect(hasReadableScreenText('')).toBe(false)
    expect(hasReadableScreenText('   \n ')).toBe(false)
    expect(hasReadableScreenText('w')).toBe(false)
    expect(hasReadableScreenText('ab')).toBe(false)
  })

  it('accepts frames with 3 or more non-whitespace characters', () => {
    expect(hasReadableScreenText('abc')).toBe(true)
    expect(hasReadableScreenText('File Edit View')).toBe(true)
  })
})

describe('selectReadableDisplayCapture', () => {
  it('keeps the cursor display immediately when it has readable text', async () => {
    const s3 = { display_id: '3', img: 'wallpaper+window' }
    const s1 = { display_id: '1', img: 'primary' }
    const readText = vi.fn(async () => 'Quarterly roadmap review')
    const encodeSource = vi.fn(async (s: typeof s3) => ({
      image: s.img,
      ocrImage: s.img,
      width: 1280,
      height: 720,
      print: null
    }))
    const res = await selectReadableDisplayCapture({
      src: s3,
      matched: s3,
      sources: [s3, s1],
      primaryDisplayId: 1,
      encodeSource,
      readText
    })
    expect(res.src).toBe(s3)
    expect(res.matched).toBe(s3)
    expect(encodeSource).toHaveBeenCalledTimes(1)
  })

  it('falls back to the primary display (marking matched undefined for displayMismatch) when the cursor display has only wallpaper', async () => {
    const s3 = { display_id: '3', img: 'wallpaper-only' }
    const s2 = { display_id: '2', img: 'fold-display' }
    const s1 = { display_id: '1', img: 'retina-primary' }
    const readText = vi.fn(async (img: string) => {
      if (img === 'wallpaper-only') return 'w'
      if (img === 'retina-primary') return 'Mantu Q4 Architecture Spec'
      return 'Other text'
    })
    const encodeSource = vi.fn(async (s: typeof s3) => ({
      image: s.img,
      ocrImage: s.img,
      width: 1280,
      height: 720,
      print: null
    }))
    const res = await selectReadableDisplayCapture({
      src: s3,
      matched: s3,
      sources: [s3, s2, s1],
      primaryDisplayId: 1,
      encodeSource,
      readText
    })
    expect(res.src).toBe(s1)
    expect(res.matched).toBeUndefined()
    expect(res.encoded?.image).toBe('retina-primary')
    // Primary display (id 1) was checked before secondary display (id 2)
    expect(encodeSource.mock.calls.map((c) => c[0].display_id)).toEqual(['3', '1'])
  })

  it('keeps the original frame when all connected displays are blank', async () => {
    const s3 = { display_id: '3', img: 'blank-3' }
    const s1 = { display_id: '1', img: 'blank-1' }
    const res = await selectReadableDisplayCapture({
      src: s3,
      matched: s3,
      sources: [s3, s1],
      primaryDisplayId: 1,
      encodeSource: async (s) => ({ image: s.img, width: 1280, height: 720, print: null }),
      readText: async () => ''
    })
    expect(res.src).toBe(s3)
    expect(res.matched).toBe(s3)
    expect(res.encoded?.image).toBe('blank-3')
  })
})
