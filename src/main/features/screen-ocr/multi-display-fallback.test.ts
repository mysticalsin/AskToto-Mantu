import { describe, expect, it, vi } from 'vitest'
import {
  hasReadableScreenText,
  matchDisplaySource,
  parseDisplayIdFromSourceId,
  selectReadableDisplayCapture,
  substantiveScreenTextScore
} from './multi-display-fallback'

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
    expect(res.switched).toBe(false)
    expect(res.encoded?.image).toBe('blank-3')
  })

  it('falls back from a blank macOS monitor showing only menu-bar chrome to the monitor with real app windows', async () => {
    const extBlank = { id: 'screen:200:0', display_id: '200', img: 'ext-menu-bar-only' }
    const builtInWork = { id: 'screen:100:0', display_id: '100', img: 'work-slides' }
    expect(substantiveScreenTextScore('Finder File Edit View Go Window Help Mon Nov 30 18:45 100%')).toBe(0)
    expect(substantiveScreenTextScore('Metis QA File Edit View Window Help Mon Nov 30 18:45 100%')).toBe(0)
    const readText = vi.fn(async (img: string) =>
      img === 'ext-menu-bar-only'
        ? 'Finder File Edit View Go Window Help Mon Nov 30 18:45 100%'
        : 'Q4 Revenue Forecast - Mantu Consulting Board Deck'
    )
    const res = await selectReadableDisplayCapture({
      src: extBlank,
      matched: extBlank,
      sources: [extBlank, builtInWork],
      primaryDisplayId: 100,
      encodeSource: async (s) => ({ image: s.img, ocrImage: s.img, width: 1280, height: 720, print: null }),
      readText
    })
    expect(res.src).toBe(builtInWork)
    expect(res.switched).toBe(true)
    expect(res.matched).toBeUndefined()
  })

  it('matches displays across display_id, source.id (screen:<id>:0), and ordinal index on any monitor setup', () => {
    const displays = [{ id: 101 }, { id: 202 }, { id: 303 }]
    const sourcesWithSourceIdOnly = [
      { id: 'screen:101:0', display_id: '' },
      { id: 'screen:202:0', display_id: '' },
      { id: 'screen:303:0', display_id: '' }
    ]
    expect(parseDisplayIdFromSourceId('screen:202:0')).toBe('202')
    expect(matchDisplaySource(sourcesWithSourceIdOnly, 202, displays)?.id).toBe('screen:202:0')

    const sourcesWithBlankIds = [
      { id: 'screen:0:0', display_id: '' },
      { id: 'screen:1:0', display_id: '' },
      { id: 'screen:2:0', display_id: '' }
    ]
    expect(matchDisplaySource(sourcesWithBlankIds, 303, displays)?.id).toBe('screen:2:0')
  })

  it('keeps scanning past a score-0 menu-bar display when the cursor monitor is completely blank', async () => {
    const blankCursor = { id: 'screen:1:0', display_id: '1', img: 'blank' }
    const menuOnly = { id: 'screen:2:0', display_id: '2', img: 'menu' }
    const workMonitor = { id: 'screen:3:0', display_id: '3', img: 'work' }
    const readText = vi.fn(async (img: string) => {
      if (img === 'blank') return ''
      if (img === 'menu') return 'Metis QA File Edit View Window Help Mon Nov 30 18:45 100%'
      return 'Quarterly P&L Forecast and Client Renewal Plan'
    })
    const res = await selectReadableDisplayCapture({
      src: blankCursor,
      matched: blankCursor,
      sources: [blankCursor, menuOnly, workMonitor],
      primaryDisplayId: 2,
      encodeSource: async (s) => ({ image: s.img, ocrImage: s.img, width: 1280, height: 720, print: null }),
      readText
    })
    expect(res.src).toBe(workMonitor)
    expect(res.switched).toBe(true)
  })
})
