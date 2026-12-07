import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { tilesFromLabels, type OcrLine } from './tiles'
import { scoreSpeakingTiles, SPEAKING_RING } from './scores'
import {
  noteScreenScores,
  noteVoiceSegment,
  resetScreenSpeakers,
  screenSpeakerSnapshot,
  setScreenUserName
} from './session'

const PURPLE: readonly [number, number, number, number] = [127, 133, 245, 255]
const DARK: readonly [number, number, number, number] = [24, 24, 28, 255]
const WIDTH = 220
const HEIGHT = 120
const LABEL: OcrLine = { text: '', x: 40, y: 90, w: 72, h: 12 }

afterEach(() => {
  resetScreenSpeakers()
})

function paint(name: string): { name: string; score: number }[] {
  const line = { ...LABEL, text: name }
  const data = new Uint8Array(WIDTH * HEIGHT * 4)
  for (let i = 0; i < data.length; i += 4) {
    data[i] = DARK[0]
    data[i + 1] = DARK[1]
    data[i + 2] = DARK[2]
    data[i + 3] = 255
  }
  const tile = tilesFromLabels([line], WIDTH, HEIGHT)[0]
  if (!tile) return []
  const ring = SPEAKING_RING
  for (let y = tile.y; y < tile.y + tile.h; y++) {
    for (let x = tile.x; x < tile.x + tile.w; x++) {
      const edge = x < tile.x + ring || y < tile.y + ring || x >= tile.x + tile.w - ring || y >= tile.y + tile.h - ring
      if (!edge || x < 0 || y < 0 || x >= WIDTH || y >= HEIGHT) continue
      const i = (y * WIDTH + x) * 4
      data[i] = PURPLE[0]
      data[i + 1] = PURPLE[1]
      data[i + 2] = PURPLE[2]
      data[i + 3] = 255
    }
  }
  return scoreSpeakingTiles({ width: WIDTH, height: HEIGHT, data, lines: [line] })
}

function clipSeconds(id: string): number {
  const raw = JSON.parse(readFileSync(join(process.cwd(), 'test-fixtures/asr-bench/manifest.json'), 'utf8')) as {
    clips: { id: string; seconds: number }[]
  }
  const clip = raw.clips.find((item) => item.id === id)
  if (!clip || !(clip.seconds > 0)) throw new Error(`missing bench duration for ${id}`)
  return clip.seconds
}

function thirds(start: number, seconds: number): Array<[number, number]> {
  const ms = Math.round(seconds * 1000)
  const slice = Math.floor(ms / 3)
  return [
    [start, start + slice],
    [start + slice, start + slice * 2],
    [start + slice * 2, start + ms]
  ]
}

describe('synthetic meeting frames and two bench voices', () => {
  it('names both voices and the mic, and records time to bind', () => {
    const firstSeconds = clipSeconds('en-au-clean')
    const secondSeconds = clipSeconds('en-in-clean')
    expect(firstSeconds).not.toBe(secondSeconds)
    const roster = ['Nia Quill', 'Orin Pell']
    setScreenUserName('Quinn Host')
    const firstStart = 0
    const first = thirds(firstStart, firstSeconds)
    const secondStart = first[2]![1] + 500
    const second = thirds(secondStart, secondSeconds)
    const plan = [
      { cluster: 'Speaker 1', name: 'Nia Quill', parts: first },
      { cluster: 'Speaker 2', name: 'Orin Pell', parts: second }
    ]
    for (const voice of plan) {
      for (const [startMs, endMs] of voice.parts) {
        noteVoiceSegment({ cluster: voice.cluster, startMs, endMs, channel: 'loopback' })
        for (let t = startMs; t <= endMs; t += 200) {
          const scores = paint(voice.name)
          noteScreenScores({
            platform: 'darwin',
            bundleId: 'com.microsoft.teams2',
            title: 'Microsoft Teams',
            permission: 'granted',
            screenContextOn: true,
            excluded: false,
            privateWindow: false,
            scores,
            at: t
          })
        }
      }
    }
    noteVoiceSegment({ cluster: 'you', startMs: 0, endMs: 2_000, channel: 'mic' })
    const shot = screenSpeakerSnapshot()
    expect(shot.names['Speaker 1']).toBe('Nia Quill')
    expect(shot.names['Speaker 2']).toBe('Orin Pell')
    expect(shot.names.you).toBe('Quinn Host')
    const expected = [
      ['Speaker 1', first[1]![1] - firstStart],
      ['Speaker 2', second[1]![1] - secondStart]
    ] as const
    for (const [cluster, wait] of expected) {
      expect(shot.boundAt[cluster]).toBe(wait + (cluster === 'Speaker 1' ? firstStart : secondStart))
    }
    const decided = ['Speaker 1', 'Speaker 2', 'you']
    const correct = decided.filter((cluster) => {
      if (cluster === 'you') return shot.names[cluster] === 'Quinn Host'
      if (cluster === 'Speaker 1') return shot.names[cluster] === 'Nia Quill'
      return shot.names[cluster] === 'Orin Pell'
    }).length
    expect(correct / decided.length).toBe(1)
    expect(decided.length - correct).toBe(0)
    expect(roster).toContain(shot.names['Speaker 1'])
  })
})
