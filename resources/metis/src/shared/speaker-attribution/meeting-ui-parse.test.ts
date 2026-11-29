import { describe, expect, it } from 'vitest'
import { observationsFromOcr } from './parse-ocr'
import { appFromTitle, parseMeetingUi } from './parse-meeting-ui'
import type { MeetingUiSnapshot } from './types'

const MINA = 'Mina Cho'
const JULES = 'Jules Berger'
const SAM = 'Sam Okonkwo'

function windowOf(atMs: number, active: string): MeetingUiSnapshot {
  return {
    atMs,
    platform: 'darwin',
    title: 'Meet - abc-defg-hij',
    nodes: [
      {
        role: 'group',
        name: 'Participants',
        children: [
          { role: 'text', name: MINA },
          { role: 'text', name: JULES },
          { role: 'text', name: SAM }
        ]
      },
      {
        role: 'group',
        description: `${active}, speaking`,
        children: [{ role: 'text', name: active }]
      },
      {
        role: 'group',
        name: 'Live captions',
        children: [
          { role: 'text', name: active },
          { role: 'text', name: 'We should ship the roster before Friday.' }
        ]
      }
    ]
  }
}

describe('meeting window parser', () => {
  it('reads a roster, a speaking tile, and a caption, and ignores the window title', () => {
    const parsed = parseMeetingUi(windowOf(1_000, MINA))
    expect(parsed.app).toBe('meet')
    expect(parsed.roster).toEqual([MINA, JULES, SAM])
    expect(parsed.observations).toContainEqual({ atMs: 1_000, kind: 'tile', name: MINA })
    expect(parsed.observations).toContainEqual({
      atMs: 1_000,
      kind: 'caption',
      name: MINA,
      text: 'We should ship the roster before Friday.'
    })
    expect(parsed.observations.some((item) => item.name === 'Meet - abc-defg-hij')).toBe(false)
  })

  it('treats the same tree on Windows as on macOS', () => {
    const mac = parseMeetingUi(windowOf(5, JULES))
    const win = parseMeetingUi({ ...windowOf(5, JULES), platform: 'win32' })
    expect(win.roster).toEqual(mac.roster)
    expect(win.observations).toEqual(mac.observations)
  })

  it('returns an empty reading for empty, malformed, and non-object nodes', () => {
    expect(parseMeetingUi(null)).toEqual({ app: 'unknown', roster: [], observations: [] })
    expect(parseMeetingUi({ atMs: Number.NaN, nodes: undefined }).observations).toEqual([])
    expect(parseMeetingUi({ atMs: 1, nodes: [null as never, { name: 4 as never }] }).roster).toEqual([])
  })

  it('does not treat meeting chrome or a reduced-motion label as a person', () => {
    const parsed = parseMeetingUi({
      atMs: 1,
      title: 'Zoom Meeting',
      nodes: [
        { role: 'button', name: 'Mute' },
        { role: 'button', name: 'Leave' },
        { role: 'text', description: 'prefers-reduced-motion' },
        { role: 'text', name: 'Note: bring the doc' }
      ]
    })
    expect(parsed.app).toBe('zoom')
    expect(parsed.observations).toEqual([])
    expect(parsed.roster).toEqual([])
  })

  it('keeps a Name: words line outside captions only when the name has two tokens', () => {
    const parsed = parseMeetingUi({
      atMs: 2,
      appHint: 'zoom',
      nodes: [{ role: 'text', name: `${JULES}: I can review the copy tonight.` }]
    })
    expect(parsed.observations).toEqual([
      { atMs: 2, kind: 'caption', name: JULES, text: 'I can review the copy tonight.' }
    ])
  })

  it('drops a name the roster does not list', () => {
    const parsed = parseMeetingUi({
      atMs: 3,
      nodes: [
        { role: 'group', name: 'Participants', children: [{ role: 'text', name: MINA }] },
        { role: 'text', description: `${JULES}, speaking` }
      ]
    })
    expect(parsed.observations).toEqual([])
  })

  it('maps titles to apps and does not treat a notes window as Meet', () => {
    expect(appFromTitle('Meeting notes')).toBe('unknown')
    expect(appFromTitle('Meet - abc-defg-hij')).toBe('meet')
    expect(appFromTitle('Microsoft Teams')).toBe('teams')
    expect(appFromTitle(undefined, 'zoom')).toBe('zoom')
  })
})

describe('ocr fallback', () => {
  it('reads a caption line and ignores a blank frame', () => {
    expect(observationsFromOcr([], 1, [])).toEqual([])
    expect(observationsFromOcr([{ text: '   ', x: 0, y: 0, w: 1, h: 1 }], 1, [])).toEqual([])
    expect(
      observationsFromOcr(
        [{ text: `${SAM}: The Windows build is ready now.`, x: 0, y: 900, w: 400, h: 20 }],
        9,
        []
      )
    ).toEqual([{ atMs: 9, kind: 'caption', name: SAM, text: 'The Windows build is ready now.' }])
  })

  it('accepts a one-token name in the caption band and rejects a note', () => {
    const words = 'The Windows build is ready now.'
    const bottom = { text: `Sam: ${words}`, x: 0, y: 900, w: 10, h: 12 }
    expect(observationsFromOcr([bottom], 9, [], 1_000).map((item) => item.name)).toEqual(['Sam'])
    expect(observationsFromOcr([{ ...bottom, y: 400 }], 9, [], 1_000)).toEqual([])
    const note = { text: 'Note: bring the doc', x: 0, y: 900, w: 10, h: 12 }
    expect(observationsFromOcr([note], 9, [], 1_000)).toEqual([])
  })

  it('pairs a name above words only in the caption band', () => {
    const lines = [
      { text: MINA, x: 10, y: 20, w: 80, h: 16 },
      { text: 'We should ship the roster before Friday.', x: 10, y: 40, w: 300, h: 16 },
      { text: JULES, x: 10, y: 400, w: 80, h: 16 },
      { text: 'This middle label is not a caption.', x: 10, y: 420, w: 200, h: 16 }
    ]
    const found = observationsFromOcr(lines, 4, [], 1_000)
    expect(found.map((item) => item.name)).toEqual([MINA])
  })
})
