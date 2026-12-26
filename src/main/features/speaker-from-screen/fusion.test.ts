import { describe, expect, it } from 'vitest'
import { bindClusters } from './align'
import {
  FUSION_BIND_SCORE,
  scoreSpeakingTiles,
  SPEAKING_RING,
  SPEAKING_SCORE_ON,
  type NameScore,
  type ScoreFrame
} from './scores'
import { listIconBox, tilesFromLabels, type OcrLine, type TileBox } from './tiles'
import { createScoreTracker } from './track'

type Rgb = readonly [number, number, number]

const INDIGO: Rgb = [0x5b, 0x5f, 0xc7]
const LIGHT: Rgb = [0x7f, 0x85, 0xf5]
const MUTED_RED: Rgb = [0xc4, 0x31, 0x4b]
const DARK: Rgb = [0x20, 0x20, 0x24]
const GREY: Rgb = [0x48, 0x46, 0x44]

function setPixel(frame: ScoreFrame, x: number, y: number, [r, g, b]: Rgb): void {
  if (x < 0 || y < 0 || x >= frame.width || y >= frame.height) return
  const i = (y * frame.width + x) * 4
  if (i < 0 || i + 3 >= frame.data.length) return
  if (frame.order === 'bgra') {
    frame.data[i] = b
    frame.data[i + 1] = g
    frame.data[i + 2] = r
  } else {
    frame.data[i] = r
    frame.data[i + 1] = g
    frame.data[i + 2] = b
  }
  frame.data[i + 3] = 255
}

function makeFrame(
  width: number,
  height: number,
  lines: OcrLine[],
  order: 'rgba' | 'bgra' = 'rgba',
  bg: Rgb = DARK
): ScoreFrame {
  const frame: ScoreFrame = { width, height, data: new Uint8Array(width * height * 4), lines, order }
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) setPixel(frame, x, y, bg)
  }
  return frame
}

function fillRect(frame: ScoreFrame, x: number, y: number, w: number, h: number, rgb: Rgb): void {
  for (let py = y; py < y + h; py++) {
    for (let px = x; px < x + w; px++) setPixel(frame, px, py, rgb)
  }
}

function drawTileRing(frame: ScoreFrame, x: number, y: number, w: number, h: number, rgb: Rgb): void {
  const t = 3
  fillRect(frame, x, y, w, t, rgb)
  fillRect(frame, x, y + h - t, w, t, rgb)
  fillRect(frame, x, y, t, h, rgb)
  fillRect(frame, x + w - t, y, t, h, rgb)
}

function tileLabel(name: string, tileX: number, tileY: number, tileH: number): OcrLine {
  return { text: name, x: tileX + 12, y: tileY + tileH - 26, w: 96, h: 16 }
}

function paintGuessedRing(frame: ScoreFrame, rgb: Rgb): void {
  const tile = tilesFromLabels(frame.lines, frame.width, frame.height)[0]
  if (!tile) return
  const ring: TileBox = tile
  fillRect(frame, ring.x, ring.y, ring.w, SPEAKING_RING, rgb)
  fillRect(frame, ring.x, ring.y + ring.h - SPEAKING_RING, ring.w, SPEAKING_RING, rgb)
  fillRect(frame, ring.x, ring.y, SPEAKING_RING, ring.h, rgb)
  fillRect(frame, ring.x + ring.w - SPEAKING_RING, ring.y, SPEAKING_RING, ring.h, rgb)
}

function scoreOf(frame: ScoreFrame, name: string): number {
  return scoreSpeakingTiles(frame).find((row) => row.name === name)?.score ?? 0
}

/** Five steady frames, then two loopback segments on voice-1. 0.45 stays Speaker A. */
function boundVoice(scores: readonly NameScore[], rosterName: string): string | undefined {
  const tracker = createScoreTracker()
  const events = [0, 400, 800, 1_200, 1_600].flatMap((t) => tracker.push(scores, t))
  return bindClusters({
    roster: [rosterName],
    events,
    segments: [
      { cluster: 'voice-1', startMs: 800, endMs: 1_200, channel: 'loopback' },
      { cluster: 'voice-1', startMs: 1_200, endMs: 1_700, channel: 'loopback' }
    ]
  }).names['voice-1']
}

const clara: OcrLine = { text: 'Clara Diaz', x: 430, y: 120, w: 88, h: 16 }

describe('Teams ring fusion accuracy', () => {
  it('scores the indigo ring on the speaking tile and leaves the grey neighbour off', () => {
    for (const order of ['rgba', 'bgra'] as const) {
      const alice = tileLabel('Alice Martin', 24, 40, 200)
      const bob = tileLabel('Bob Chen', 310, 40, 200)
      const frame = makeFrame(640, 360, [alice, bob], order)
      drawTileRing(frame, 24, 40, 260, 200, INDIGO)
      drawTileRing(frame, 310, 40, 260, 200, GREY)
      expect(scoreOf(frame, 'Alice Martin')).toBeGreaterThanOrEqual(SPEAKING_SCORE_ON)
      expect(scoreOf(frame, 'Bob Chen')).toBeLessThan(SPEAKING_SCORE_ON)
    }
  })

  it('binds a voice when the real tile ring misses the guessed box', () => {
    const alice: OcrLine = { text: 'Alice Martin', x: 36, y: 214, w: 96, h: 16 }
    const frame = makeFrame(640, 360, [alice], 'bgra')
    drawTileRing(frame, 24, 40, 260, 200, INDIGO)
    const scores = scoreSpeakingTiles(frame)
    expect(FUSION_BIND_SCORE).toBe(0.9)
    expect(scores).toEqual([{ name: 'Alice Martin', score: FUSION_BIND_SCORE }])
    expect(boundVoice(scores, 'Alice Martin')).toBe('Alice Martin')
  })

  it('scores two simultaneous light-indigo rings as two speakers', () => {
    const alice = tileLabel('Alice Martin', 24, 40, 200)
    const bob = tileLabel('Bob Chen', 310, 40, 200)
    const frame = makeFrame(640, 360, [alice, bob], 'bgra')
    drawTileRing(frame, 24, 40, 260, 200, LIGHT)
    drawTileRing(frame, 310, 40, 260, 200, LIGHT)
    expect(scoreOf(frame, 'Alice Martin')).toBeGreaterThanOrEqual(SPEAKING_SCORE_ON)
    expect(scoreOf(frame, 'Bob Chen')).toBeGreaterThanOrEqual(SPEAKING_SCORE_ON)
  })

  it('scores a small speaking-wave cluster to the right of a participant-pane name', () => {
    const frame = makeFrame(640, 360, [clara], 'bgra')
    fillRect(frame, clara.x + clara.w + 12, clara.y + 2, 4, 4, INDIGO)
    const scores = scoreSpeakingTiles(frame)
    expect(scores).toEqual([{ name: 'Clara Diaz', score: FUSION_BIND_SCORE }])
    expect(boundVoice(scores, 'Clara Diaz')).toBe('Clara Diaz')
  })

  it('scores a small avatar cluster to the left of a participant-pane name', () => {
    const frame = makeFrame(640, 360, [clara], 'rgba')
    fillRect(frame, clara.x - 24, clara.y + 1, 4, 4, LIGHT)
    expect(scoreOf(frame, 'Clara Diaz')).toBe(FUSION_BIND_SCORE)
  })

  it('rejects a participant row when a red mute icon sits beside the purple mark', () => {
    const frame = makeFrame(640, 360, [clara], 'bgra')
    const icon = listIconBox(clara)
    expect(icon).not.toBeNull()
    fillRect(frame, icon!.x, icon!.y, icon!.w, icon!.h, LIGHT)
    fillRect(frame, clara.x + clara.w + 12, clara.y + 2, 4, 4, MUTED_RED)
    expect(scoreOf(frame, 'Clara Diaz')).toBeLessThan(SPEAKING_SCORE_ON)
  })

  it('counts a corner arc once and keeps the first spelling of a folded name', () => {
    const label = tileLabel('Alice Martin', 24, 40, 200)
    const pane: OcrLine = { text: '  alice   martin ', x: 430, y: 120, w: 88, h: 16 }
    const frame = makeFrame(640, 360, [label, pane], 'bgra')
    fillRect(frame, 24, 224, 3, 12, INDIGO)
    fillRect(frame, 28, 237, 12, 3, INDIGO)
    fillRect(frame, 25, 235, 4, 4, INDIGO)
    fillRect(frame, pane.x + pane.w + 12, pane.y + 2, 4, 4, INDIGO)
    expect(scoreSpeakingTiles(frame).map((row) => row.name)).toEqual(['Alice Martin'])
    expect(scoreOf(frame, 'Alice Martin')).toBeGreaterThanOrEqual(SPEAKING_SCORE_ON)
  })

  it('keeps the spelling of the folded line that scores higher', () => {
    const label = tileLabel('Alice Martin', 24, 40, 200)
    const pane: OcrLine = { text: 'alice martin', x: 430, y: 120, w: 88, h: 16 }
    const frame = makeFrame(640, 360, [pane, label], 'bgra')
    drawTileRing(frame, 24, 40, 260, 200, INDIGO)
    const icon = listIconBox(pane)
    expect(icon).not.toBeNull()
    fillRect(frame, icon!.x, icon!.y, icon!.w, icon!.h, LIGHT)
    fillRect(frame, pane.x + pane.w + 12, pane.y + 2, 4, 4, MUTED_RED)
    const rows = scoreSpeakingTiles(frame)
    expect(rows.map((row) => row.name)).toEqual(['Alice Martin'])
    expect(rows[0]?.score).toBeGreaterThanOrEqual(SPEAKING_SCORE_ON)
    expect(rows[0]?.score).toBe(FUSION_BIND_SCORE)
    expect(rows.find((row) => row.name === 'alice martin')).toBeUndefined()
  })

  it('drops caption lines, meeting chrome, addresses, digit strings, and the operator key', () => {
    const labels = ['Nia: hello', 'Mute', 'Share screen', 'ada@example.com', 'Room 123456', '__operator__']
    for (const text of labels) {
      const frame = makeFrame(220, 120, [{ text, x: 40, y: 90, w: 80, h: 12 }])
      paintGuessedRing(frame, LIGHT)
      expect(scoreSpeakingTiles(frame), text).toEqual([])
    }
  })

  it('collapses a control character inside an otherwise real name', () => {
    const frame = makeFrame(220, 120, [{ text: 'Nia\u0000Quill', x: 40, y: 90, w: 64, h: 12 }])
    paintGuessedRing(frame, LIGHT)
    expect(scoreSpeakingTiles(frame)).toEqual([{ name: 'Nia Quill', score: expect.any(Number) }])
    expect(scoreOf(frame, 'Nia Quill')).toBeGreaterThanOrEqual(SPEAKING_SCORE_ON)
  })

  it('drops a label longer than 80 characters', () => {
    const text = `Ada ${'L'.repeat(80)}`
    const frame = makeFrame(220, 120, [{ text, x: 40, y: 90, w: 80, h: 12 }])
    paintGuessedRing(frame, LIGHT)
    expect(scoreSpeakingTiles(frame)).toEqual([])
  })

  it('skips a malformed line and a non-array line list without throwing', () => {
    const frame = makeFrame(220, 120, [{ text: 'Nia Quill', x: 40, y: 90, w: 64, h: 12 }])
    paintGuessedRing(frame, LIGHT)
    const broken = frame.lines as OcrLine[]
    broken.push(null as unknown as OcrLine)
    expect(scoreOf(frame, 'Nia Quill')).toBeGreaterThanOrEqual(SPEAKING_SCORE_ON)
    const bare = { ...frame, lines: undefined as unknown as OcrLine[] }
    expect(scoreSpeakingTiles(bare)).toEqual([])
  })

  it('drops pure OCR icon noise and recovers clean roster names from noisy Teams tile labels', () => {
    for (const noise of ['# XYwp TSP Par of', 'XYwp TSP', 'Partager', 'Muet', 'Organisateur']) {
      const frame = makeFrame(320, 160, [{ text: noise, x: 40, y: 110, w: 140, h: 14 }])
      paintGuessedRing(frame, LIGHT)
      expect(scoreSpeakingTiles(frame), noise).toEqual([])
    }

    const noisyLabel = tileLabel('# XYwp TSP Par of Alice Martin', 24, 40, 200)
    const frame = makeFrame(640, 360, [noisyLabel], 'bgra')
    drawTileRing(frame, 24, 40, 260, 200, INDIGO)
    const scores = scoreSpeakingTiles(frame)
    // When Alice Martin is on the Outlook/call roster, bindClusters recovers the clean name.
    expect(boundVoice(scores, 'Alice Martin')).toBe('Alice Martin')
    // When NOT on any roster/people list, the garbled OCR string must never be bound as a person.
    const tracker = createScoreTracker()
    const events = [0, 400, 800, 1_200, 1_600].flatMap((t) => tracker.push(scores, t))
    const unbound = bindClusters({
      roster: [],
      people: [],
      events,
      segments: [
        { cluster: 'voice-1', startMs: 800, endMs: 1_200, channel: 'loopback' },
        { cluster: 'voice-1', startMs: 1_200, endMs: 1_700, channel: 'loopback' }
      ]
    })
    expect(unbound.names['voice-1']).toBeUndefined()
  })
})
