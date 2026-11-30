import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import {
  detectTeamsActiveSpeakers,
  isTeamsSpeakingAccent,
  type OcrTextLine,
  type PixelFrame,
  TEAMS_RING_OCR_KILL_SWITCH
} from './teams-ring-pixel'

type Rgb = readonly [number, number, number]

const INDIGO: Rgb = [0x5b, 0x5f, 0xc7]
const LIGHT_INDIGO: Rgb = [0x7f, 0x85, 0xf5]
const MUTED_RED: Rgb = [0xc4, 0x31, 0x4b]
const DARK_BG: Rgb = [0x20, 0x20, 0x24]
const TILE_BORDER_GREY: Rgb = [0x48, 0x46, 0x44]

function setPixel(frame: PixelFrame, x: number, y: number, [r, g, b]: Rgb): void {
  if (x < 0 || x >= frame.width || y < 0 || y >= frame.height) return
  const idx = (y * frame.width + x) * 4
  if (idx < 0 || idx + 3 >= frame.data.length) return
  if (frame.format === 'bgra') {
    frame.data[idx] = b
    frame.data[idx + 1] = g
    frame.data[idx + 2] = r
    frame.data[idx + 3] = 255
  } else {
    frame.data[idx] = r
    frame.data[idx + 1] = g
    frame.data[idx + 2] = b
    frame.data[idx + 3] = 255
  }
}

function makeFrame(width: number, height: number, format: 'bgra' | 'rgba' = 'bgra', bg: Rgb = DARK_BG): PixelFrame {
  const frame: PixelFrame = {
    data: new Uint8Array(width * height * 4),
    width,
    height,
    format
  }
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) setPixel(frame, x, y, bg)
  }
  return frame
}

function fillRect(frame: PixelFrame, x: number, y: number, w: number, h: number, rgb: Rgb): void {
  for (let py = y; py < y + h; py += 1) {
    for (let px = x; px < x + w; px += 1) setPixel(frame, px, py, rgb)
  }
}

function drawTileRing(
  frame: PixelFrame,
  tileX: number,
  tileY: number,
  tileW: number,
  tileH: number,
  rgb: Rgb,
  thickness = 3
): void {
  fillRect(frame, tileX, tileY, tileW, thickness, rgb)
  fillRect(frame, tileX, tileY + tileH - thickness, tileW, thickness, rgb)
  fillRect(frame, tileX, tileY, thickness, tileH, rgb)
  fillRect(frame, tileX + tileW - thickness, tileY, thickness, tileH, rgb)
}

function tileLabel(name: string, tileX: number, tileY: number, tileH: number): OcrTextLine {
  return { text: name, x: tileX + 12, y: tileY + tileH - 26, w: 96, h: 16 }
}

describe('Teams speaking-ring and participant-icon pixel detector', () => {
  it('classifies Teams purple/indigo accents and rejects neutral grey, white, and red mute colors', () => {
    expect(isTeamsSpeakingAccent(...INDIGO)).toBe(true)
    expect(isTeamsSpeakingAccent(...LIGHT_INDIGO)).toBe(true)
    expect(isTeamsSpeakingAccent(...MUTED_RED)).toBe(false)
    expect(isTeamsSpeakingAccent(255, 255, 255)).toBe(false)
    expect(isTeamsSpeakingAccent(128, 128, 132)).toBe(false)
    expect(isTeamsSpeakingAccent(...DARK_BG)).toBe(false)
  })

  it('1. detects a single Teams video tile with a #5B5FC7 speaking ring around Alice Martin', () => {
    for (const format of ['bgra', 'rgba'] as const) {
      const frame = makeFrame(640, 360, format)
      drawTileRing(frame, 24, 40, 260, 200, INDIGO)
      drawTileRing(frame, 310, 40, 260, 200, TILE_BORDER_GREY)
      const lines: OcrTextLine[] = [tileLabel('Alice Martin', 24, 40, 200), tileLabel('Bob Chen', 310, 40, 200)]
      expect(detectTeamsActiveSpeakers(frame, lines, [])).toEqual({
        active: [{ name: 'Alice Martin', kind: 'tile-ring' }],
        overlap: false
      })
    }
  })

  it('2. flags overlap when two video tiles have simultaneous #7F85F5 speaking rings', () => {
    const frame = makeFrame(640, 360, 'bgra')
    drawTileRing(frame, 24, 40, 260, 200, LIGHT_INDIGO)
    drawTileRing(frame, 310, 40, 260, 200, LIGHT_INDIGO)
    const lines: OcrTextLine[] = [tileLabel('Alice Martin', 24, 40, 200), tileLabel('Bob Chen', 310, 40, 200)]
    expect(detectTeamsActiveSpeakers(frame, lines, [])).toEqual({
      active: [
        { name: 'Alice Martin', kind: 'tile-ring' },
        { name: 'Bob Chen', kind: 'tile-ring' }
      ],
      overlap: true
    })
  })

  it('3. detects a participant-list row with a purple avatar ring or speaker wave icon beside Clara Diaz', () => {
    const waveFrame = makeFrame(640, 360, 'bgra')
    const clara: OcrTextLine = { text: 'Clara Diaz', x: 430, y: 120, w: 88, h: 16 }
    fillRect(waveFrame, clara.x + clara.w + 12, clara.y + 2, 4, 4, INDIGO)
    expect(detectTeamsActiveSpeakers(waveFrame, [clara], [])).toEqual({
      active: [{ name: 'Clara Diaz', kind: 'participant-icon' }],
      overlap: false
    })

    const avatarFrame = makeFrame(640, 360, 'rgba')
    fillRect(avatarFrame, clara.x - 24, clara.y + 1, 4, 4, LIGHT_INDIGO)
    expect(detectTeamsActiveSpeakers(avatarFrame, [clara], [])).toEqual({
      active: [{ name: 'Clara Diaz', kind: 'participant-icon' }],
      overlap: false
    })
  })

  it('4. rejects a muted participant row with a #C4314B red mic icon', () => {
    const frame = makeFrame(640, 360, 'bgra')
    const clara: OcrTextLine = { text: 'Clara Diaz', x: 430, y: 120, w: 88, h: 16 }
    fillRect(frame, clara.x - 24, clara.y + 1, 4, 4, INDIGO)
    fillRect(frame, clara.x + clara.w + 12, clara.y + 2, 4, 4, MUTED_RED)
    expect(detectTeamsActiveSpeakers(frame, [clara], [])).toEqual({
      active: [],
      overlap: false
    })
  })

  it('deduplicates folded speaker names across tile and participant pane and accepts corner-connected arcs', () => {
    const frame = makeFrame(640, 360, 'bgra')
    const label = tileLabel('Alice Martin', 24, 40, 200)
    fillRect(frame, 24, 224, 3, 12, INDIGO)
    fillRect(frame, 28, 237, 12, 3, INDIGO)
    fillRect(frame, 25, 235, 4, 4, INDIGO)
    const paneDuplicate: OcrTextLine = { text: '  alice   martin ', x: 430, y: 120, w: 88, h: 16 }
    fillRect(frame, paneDuplicate.x + paneDuplicate.w + 12, paneDuplicate.y + 2, 4, 4, INDIGO)
    expect(detectTeamsActiveSpeakers(frame, [label, paneDuplicate], ['Alice Martin'])).toEqual({
      active: [{ name: 'Alice Martin', kind: 'tile-ring' }],
      overlap: false
    })
  })

  it('5. returns no active speakers on blank, dark, or grey frames with name labels only', () => {
    for (const bg of [DARK_BG, TILE_BORDER_GREY, [0xf3, 0xf2, 0xf1] as const]) {
      const frame = makeFrame(640, 360, 'bgra', bg)
      const lines: OcrTextLine[] = [
        tileLabel('Alice Martin', 24, 40, 200),
        tileLabel('Bob Chen', 310, 40, 200),
        { text: 'Clara Diaz', x: 430, y: 120, w: 88, h: 16 }
      ]
      expect(detectTeamsActiveSpeakers(frame, lines, [])).toEqual({
        active: [],
        overlap: false
      })
    }
  })

  it('6. fast-check: never throws or reads out of bounds, and overlap === (active.length >= 2)', () => {
    const dimArb = fc.oneof(fc.integer({ min: -16, max: 128 }), fc.constantFrom(0, -1, 100_000, Number.NaN))
    const lineArb = fc.record({
      text: fc.oneof(
        fc.constantFrom('Alice Martin', 'Bob Chen', 'Clara Diaz', 'Mute', 'Speaker 1', ''),
        fc.string({ maxLength: 40 })
      ),
      x: fc.oneof(fc.integer({ min: -200, max: 500 }), fc.constantFrom(Number.NaN, 1_000_000)),
      y: fc.oneof(fc.integer({ min: -200, max: 500 }), fc.constantFrom(Number.NaN, 1_000_000)),
      w: fc.oneof(fc.integer({ min: -50, max: 400 }), fc.constantFrom(0, Number.NaN, 1_000_000)),
      h: fc.oneof(fc.integer({ min: -50, max: 200 }), fc.constantFrom(0, Number.NaN, 1_000_000))
    })
    const frameArb = fc.record({
      data: fc.uint8Array({ minLength: 0, maxLength: 4096 }),
      width: dimArb,
      height: dimArb,
      format: fc.constantFrom('bgra' as const, 'rgba' as const)
    })
    const rosterArb = fc.array(fc.string({ maxLength: 32 }), { maxLength: 6 })

    fc.assert(
      fc.property(frameArb, fc.array(lineArb, { maxLength: 12 }), rosterArb, (frame, lines, roster) => {
        const snapshot = frame.data.slice()
        const result = detectTeamsActiveSpeakers(frame, lines, roster)
        expect(frame.data).toEqual(snapshot)
        expect(result.overlap).toBe(result.active.length >= 2)
        const folded = result.active.map((hit) => hit.name.trim().toLowerCase().replace(/\s+/g, ' '))
        expect(new Set(folded).size).toBe(folded.length)
      }),
      { seed: 20261129, numRuns: 300 }
    )
  })

  it('7. returns empty active speakers immediately when TEAMS_RING_OCR_KILL_SWITCH is 1', () => {
    const prev = process.env[TEAMS_RING_OCR_KILL_SWITCH]
    process.env[TEAMS_RING_OCR_KILL_SWITCH] = '1'
    try {
      const frame = makeFrame(640, 360, 'bgra')
      drawTileRing(frame, 24, 40, 260, 200, INDIGO, 3)
      const alice = tileLabel('Alice Martin', 24, 40, 200)
      expect(detectTeamsActiveSpeakers(frame, [alice], ['Alice Martin'])).toEqual({
        active: [],
        overlap: false
      })
    } finally {
      if (prev === undefined) delete process.env[TEAMS_RING_OCR_KILL_SWITCH]
      else process.env[TEAMS_RING_OCR_KILL_SWITCH] = prev
    }
  })
})
