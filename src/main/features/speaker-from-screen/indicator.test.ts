import { describe, expect, it } from 'vitest'
import { isTeamsSpeakingPixel } from './color'
import { createScoreTracker, SMOOTH_HITS } from './track'
import { listIconBox, tilesFromLabels, type OcrLine, type TileBox } from './tiles'
import { scoreSpeakingTiles, SPEAKING_RING, SPEAKING_SCORE_ON, type ScoreFrame } from './scores'

const PURPLE: readonly [number, number, number, number] = [127, 133, 245, 255]
const DARK: readonly [number, number, number, number] = [24, 24, 28, 255]
const BLUE: readonly [number, number, number, number] = [0, 0, 255, 255]

function blank(width: number, height: number): Uint8Array {
  const data = new Uint8Array(width * height * 4)
  for (let i = 0; i < data.length; i += 4) {
    data[i] = DARK[0]
    data[i + 1] = DARK[1]
    data[i + 2] = DARK[2]
    data[i + 3] = 255
  }
  return data
}

function fill(
  data: Uint8Array,
  width: number,
  x: number,
  y: number,
  w: number,
  h: number,
  px: readonly [number, number, number, number]
): void {
  for (let yy = y; yy < y + h; yy++) {
    for (let xx = x; xx < x + w; xx++) {
      if (xx < 0 || yy < 0) continue
      const i = (yy * width + xx) * 4
      if (i < 0 || i + 3 >= data.length) continue
      data[i] = px[0]
      data[i + 1] = px[1]
      data[i + 2] = px[2]
      data[i + 3] = px[3]
    }
  }
}

function paintRing(data: Uint8Array, width: number, box: TileBox, px: readonly [number, number, number, number]): void {
  const ring = SPEAKING_RING
  fill(data, width, box.x, box.y, box.w, ring, px)
  fill(data, width, box.x, box.y + box.h - ring, box.w, ring, px)
  fill(data, width, box.x, box.y, ring, box.h, px)
  fill(data, width, box.x + box.w - ring, box.y, ring, box.h, px)
}

function frame(
  width: number,
  height: number,
  lines: OcrLine[],
  order: 'rgba' | 'bgra' = 'rgba'
): ScoreFrame & { data: Uint8Array } {
  return { width, height, data: blank(width, height), lines, order }
}

function swapOrder(data: Uint8Array): Uint8Array {
  const next = data.slice()
  for (let i = 0; i < next.length; i += 4) {
    const r = next[i] ?? 0
    next[i] = next[i + 2] ?? 0
    next[i + 2] = r
  }
  return next
}

const nia: OcrLine = { text: 'Nia Quill', x: 40, y: 90, w: 64, h: 12 }
const orin: OcrLine = { text: 'Orin Pell', x: 150, y: 90, w: 64, h: 12 }

describe('Teams speaking pixels', () => {
  it('accepts the Teams purple and rejects blue, grey, green, and skin', () => {
    expect(isTeamsSpeakingPixel(127, 133, 245)).toBe(true)
    expect(isTeamsSpeakingPixel(98, 100, 167)).toBe(true)
    expect(isTeamsSpeakingPixel(0, 0, 255)).toBe(false)
    expect(isTeamsSpeakingPixel(45, 140, 255)).toBe(false)
    expect(isTeamsSpeakingPixel(180, 180, 180)).toBe(false)
    expect(isTeamsSpeakingPixel(40, 200, 40)).toBe(false)
    expect(isTeamsSpeakingPixel(210, 160, 140)).toBe(false)
  })
})

describe('tile geometry', () => {
  it('places the tile above the caption and keeps the caption inside it', () => {
    const [tile] = tilesFromLabels([nia], 220, 120)
    expect(tile).toBeDefined()
    expect(tile!.y).toBeLessThan(nia.y)
    expect(tile!.x).toBeLessThanOrEqual(nia.x)
    expect(tile!.x + tile!.w).toBeGreaterThanOrEqual(nia.x)
  })

  it('splits a shared row so the two borders do not overlap', () => {
    const tiles = tilesFromLabels([nia, orin], 280, 120)
    expect(tiles).toHaveLength(2)
    const left = tiles.find((tile) => tile.name === 'Nia Quill')!
    const right = tiles.find((tile) => tile.name === 'Orin Pell')!
    expect(left.x + left.w).toBeLessThanOrEqual(right.x)
  })
})

describe('speaking ring detector', () => {
  it('scores a ring on and a dark tile off', () => {
    const on = frame(220, 120, [nia])
    const [tile] = tilesFromLabels(on.lines, on.width, on.height)
    paintRing(on.data, on.width, tile!, PURPLE)
    const off = frame(220, 120, [nia])
    const onScore = scoreSpeakingTiles(on).find((row) => row.name === 'Nia Quill')?.score ?? 0
    const offScore = scoreSpeakingTiles(off).find((row) => row.name === 'Nia Quill')?.score ?? 1
    expect(onScore).toBeGreaterThanOrEqual(SPEAKING_SCORE_ON)
    expect(offScore).toBeLessThan(SPEAKING_SCORE_ON)
  })

  it('does not let a neighbour steal a ring', () => {
    const shot = frame(280, 120, [nia, orin])
    const tiles = tilesFromLabels(shot.lines, shot.width, shot.height)
    paintRing(shot.data, shot.width, tiles.find((tile) => tile.name === 'Nia Quill')!, PURPLE)
    const scores = scoreSpeakingTiles(shot)
    expect(scores.find((row) => row.name === 'Nia Quill')?.score ?? 0).toBeGreaterThanOrEqual(SPEAKING_SCORE_ON)
    expect(scores.find((row) => row.name === 'Orin Pell')?.score ?? 1).toBeLessThan(SPEAKING_SCORE_ON)
  })

  it('rejects a solid purple fill and a pure blue ring', () => {
    const solid = frame(220, 120, [nia])
    const [tile] = tilesFromLabels(solid.lines, solid.width, solid.height)
    fill(solid.data, solid.width, tile!.x, tile!.y, tile!.w, tile!.h, PURPLE)
    const blue = frame(220, 120, [nia])
    paintRing(blue.data, blue.width, tilesFromLabels(blue.lines, blue.width, blue.height)[0]!, BLUE)
    expect(scoreSpeakingTiles(solid)[0]?.score ?? 1).toBe(0)
    expect(scoreSpeakingTiles(blue)[0]?.score ?? 1).toBeLessThan(SPEAKING_SCORE_ON)
  })

  it('reads a BGRA bitmap the same way as RGBA', () => {
    const rgba = frame(220, 120, [nia])
    paintRing(rgba.data, rgba.width, tilesFromLabels(rgba.lines, rgba.width, rgba.height)[0]!, PURPLE)
    const bgra = { ...rgba, data: swapOrder(rgba.data), order: 'bgra' as const }
    const left = scoreSpeakingTiles(rgba)[0]?.score
    const right = scoreSpeakingTiles(bgra)[0]?.score
    expect(left).toBeGreaterThanOrEqual(SPEAKING_SCORE_ON)
    expect(right).toBeCloseTo(left ?? 0, 5)
  })

  it('treats a purple square beside the name as the list speaking icon', () => {
    const shot = frame(220, 120, [nia])
    const icon = listIconBox(nia)
    expect(icon).not.toBeNull()
    fill(shot.data, shot.width, icon!.x, icon!.y, icon!.w, icon!.h, PURPLE)
    expect(scoreSpeakingTiles(shot)[0]?.score ?? 0).toBeGreaterThanOrEqual(0.5)
  })

  it('ignores seeded noise', () => {
    let seed = 1
    const next = (): number => {
      seed = (seed * 1664525 + 1013904223) >>> 0
      return seed
    }
    const shot = frame(220, 120, [nia])
    for (let i = 0; i < shot.data.length; i += 4) {
      shot.data[i] = next() % 256
      shot.data[i + 1] = next() % 256
      shot.data[i + 2] = next() % 256
      shot.data[i + 3] = 255
    }
    expect(scoreSpeakingTiles(shot)[0]?.score ?? 0).toBeLessThan(SPEAKING_SCORE_ON)
  })

  it('returns nothing for an empty, short, or non-finite frame', () => {
    expect(scoreSpeakingTiles({ width: 0, height: 10, data: new Uint8Array(), lines: [nia] })).toEqual([])
    expect(scoreSpeakingTiles({ width: 4, height: 4, data: new Uint8Array(8), lines: [nia] })).toEqual([])
    const nan = frame(220, 120, [{ text: 'Nia Quill', x: Number.NaN, y: 90, w: 10, h: 12 }])
    expect(scoreSpeakingTiles(nan)).toEqual([])
  })
})

describe('ring smoothing', () => {
  it('turns a static ring on by the third frame and off after three quiet frames', () => {
    const tracker = createScoreTracker()
    let events: { name: string }[] = []
    for (let i = 0; i < SMOOTH_HITS; i++) events = tracker.push([{ name: 'Nia Quill', score: 0.9 }], i * 200)
    expect(events.map((event) => event.name)).toEqual(['Nia Quill'])
    for (let i = 0; i < SMOOTH_HITS; i++) events = tracker.push([], 1_000 + i * 200)
    expect(events).toEqual([])
  })

  it('follows two people who take turns in blocks', () => {
    const tracker = createScoreTracker()
    const heard: string[] = []
    for (let block = 0; block < 2; block++) {
      const name = block === 0 ? 'Nia Quill' : 'Orin Pell'
      for (let i = 0; i < 5; i++) {
        const events = tracker.push([{ name, score: 0.92 }], block * 1_000 + i * 200)
        for (const event of events) heard.push(event.name)
      }
    }
    expect(heard).toContain('Nia Quill')
    expect(heard).toContain('Orin Pell')
    expect(heard.lastIndexOf('Nia Quill')).toBeLessThan(heard.indexOf('Orin Pell'))
  })

  it('drops a non-finite time and starts clean after a long gap', () => {
    const tracker = createScoreTracker()
    expect(tracker.push([{ name: 'Nia Quill', score: 0.9 }], Number.NaN)).toEqual([])
    for (let i = 0; i < 3; i++) tracker.push([{ name: 'Nia Quill', score: 0.9 }], i * 200)
    const afterGap = tracker.push([{ name: 'Nia Quill', score: 0.9 }], 10_000)
    expect(afterGap).toEqual([])
  })
})
