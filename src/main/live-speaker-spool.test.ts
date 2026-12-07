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
    expect(res.lines[0].name).toBe('Speaker 1')
    expect(res.lines[1].speaker).toBe('you')
    expect(res.lines[2].name).toBe('Speaker 2')
    expect(res.lines[3].name).toBe('Speaker 1')
    expect(res.lines[4].name).toBe('Manual Name')
    expect(res.preservedBindings.get('Speaker 1')).toBe('Sarah Chen')
  })
})
