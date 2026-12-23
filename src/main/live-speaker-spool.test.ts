import { describe, expect, it } from 'vitest'
import { createLiveSpeakerSpool, realignSavedLinesWithDiarization } from './live-speaker-spool'

describe('live-speaker-spool', () => {
  it('spools remote PCM in RAM as Int16, assembles with clean timeline, and clears on take', () => {
    const spool = createLiveSpeakerSpool()
    const chunkA = new Float32Array(16_000 * 3).fill(0.25)
    const chunkB = new Float32Array(16_000 * 3).fill(-0.25)
    spool.append('live:100', chunkA, 10_000)
    spool.append('live:100', chunkB, 14_000)
    expect(spool.sizeSamples('live:100')).toBe(16_000 * 6)

    const taken = spool.takeForDiarization('live:100')
    expect(taken).not.toBeNull()
    expect(taken!.timeline).toHaveLength(2)
    expect(taken!.timeline[0].startSec).toBe(0)
    expect(taken!.timeline[0].endSec).toBeCloseTo(3.0, 2)
    expect(taken!.timeline[1].startSec).toBeCloseTo(3.25, 2)
    expect(taken!.timeline[1].endSec).toBeCloseTo(6.25, 2)
    // Spool must be wiped immediately after take so memory is never leaked
    expect(spool.sizeSamples('live:100')).toBe(0)
    expect(spool.takeForDiarization('live:100')).toBeNull()
  })

  it('realigns saved live lines onto clean neural clusters while preserving user corrections and screen OCR bindings', () => {
    const timeline = [
      { startSec: 0, endSec: 3, capturedAtMs: 10_000, durationMs: 3000 },
      { startSec: 3.25, endSec: 6.25, capturedAtMs: 15_000, durationMs: 3000 },
      { startSec: 6.5, endSec: 9.5, capturedAtMs: 21_000, durationMs: 3000 }
    ]
    const segments = [
      { startSec: 0, endSec: 3, speaker: 'Speaker 1', overlap: false },
      { startSec: 3.25, endSec: 6.25, speaker: 'Speaker 2', overlap: false },
      { startSec: 6.5, endSec: 9.5, speaker: 'Speaker 1', overlap: false }
    ]
    const savedLines = [
      { speaker: 'them' as const, name: 'Sarah Chen', text: 'First turn from Sarah', t: 10_400 },
      { speaker: 'you' as const, text: 'My own reply', t: 12_500 },
      { speaker: 'them' as const, name: 'Speaker 1', text: 'Second speaker mislabeled live as Speaker 1', t: 15_500 },
      { speaker: 'them' as const, name: 'Speaker 3', text: 'Sarah drifted into phantom Speaker 3 live', t: 21_300 },
      { speaker: 'them' as const, name: 'Manual Name', nameState: 'corrected-by-user', text: 'Locked turn', t: 21_600 }
    ]

    const res = realignSavedLinesWithDiarization(savedLines, timeline, segments)
    expect(res.lines[0].name).toBe('Sarah Chen') // a confirmed name is never overwritten
    expect(res.lines[1].speaker).toBe('you')
    // A summary written at Stop uses the live numbers, so a voice keeps the number most of its lines had.
    expect(res.lines[2].name).toBe('Speaker 1')
    expect(res.lines[3].name).toBe('Speaker 3')
    expect(res.lines[4].name).toBe('Manual Name')
    expect(res.preservedBindings.get('Speaker 3')).toBe('Sarah Chen')
  })
})

describe('live-speaker-spool: names after Stop', () => {
  const t0 = 1_700_000_000_000
  const sixSeconds = new Float32Array(16_000 * 6)
  const oneVoice = (endSec: number) => [{ startSec: 0, endSec, speaker: 'Speaker 1', overlap: false }]
  const them = (name: string, at: number) => ({ speaker: 'them' as const, name, text: 'a line', t: at })

  it('never gives a line past the recording limit the label of a speaker from the recorded part', () => {
    const spool = createLiveSpeakerSpool({ maxMinutes: 1 })
    for (let s = 6; s <= 120; s += 6) spool.append('k', sixSeconds, t0 + s * 1000)
    const taken = spool.takeForDiarization('k')!
    const lines = [them('Speaker 2', t0 + 6000), them('Speaker 1', t0 + 65_000), them('Speaker 1', t0 + 110_000)]
    const res = realignSavedLinesWithDiarization(lines, taken.timeline, oneVoice(taken.timeline.at(-1)!.endSec))
    // The recorded voice keeps its own live number, so no new "Speaker 101" appears for the later lines.
    expect(res.lines.map((l) => l.name)).toEqual(['Speaker 2', 'Speaker 1', 'Speaker 1'])
  })

  it('keeps a name the screen or a person confirmed', () => {
    const spool = createLiveSpeakerSpool({ maxMinutes: 8 })
    spool.append('k', sixSeconds, t0 + 6000)
    spool.append('k', sixSeconds, t0 + 60_000)
    const taken = spool.takeForDiarization('k')!
    const segments = [
      { startSec: 0, endSec: 6, speaker: 'Speaker 1', overlap: false },
      { startSec: 6.25, endSec: 12.25, speaker: 'Speaker 2', overlap: false }
    ]
    const lines = [them('Ada Quill', t0 + 6000), them('Ada Quill', t0 + 60_000)]
    const res = realignSavedLinesWithDiarization(lines, taken.timeline, segments)
    expect(res.lines.map((l) => l.name)).toEqual(['Ada Quill', 'Ada Quill'])
  })
})
