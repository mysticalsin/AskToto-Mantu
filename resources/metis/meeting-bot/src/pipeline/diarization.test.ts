import { describe, expect, it } from 'vitest'
import { ActiveSpeakerTimeline, Diarizer } from './diarization'

describe('diarization', () => {
  it('picks the speaker with the majority overlap', () => {
    const t = new ActiveSpeakerTimeline()
    t.mark('a', 0)
    t.mark('b', 3_000)
    t.mark(null, 5_000)
    expect(t.dominant(0, 5_000)).toBe('a') // 3 s vs 2 s
    expect(t.dominant(2_000, 5_000)).toBe('b') // 1 s vs 2 s
    expect(t.dominant(6_000, 9_000)).toBeNull()
  })

  it('counts an open interval up to the segment end and ignores duplicate marks', () => {
    const t = new ActiveSpeakerTimeline()
    t.mark('a', 1_000)
    t.mark('a', 2_000)
    expect(t.dominant(0, 10_000)).toBe('a')
    t.clear()
    expect(t.dominant(0, 10_000)).toBeNull()
  })

  it('names per-stream speakers from the roster and mixed ones from the timeline', () => {
    const t = new ActiveSpeakerTimeline()
    const d = new Diarizer(t)
    d.setRoster([
      { id: 'a', name: 'Ada Example', isHost: true, isBot: false },
      { id: 'bot', name: 'Métis notes for Ada Example', isHost: false, isBot: true }
    ])
    t.mark('a', 0)
    expect(d.speakerFor('a', 0, 5_000)).toBe('Ada Example')
    expect(d.speakerFor(null, 0, 5_000)).toBe('Ada Example')
  })

  it('falls back to stable "Speaker n" names', () => {
    const t = new ActiveSpeakerTimeline()
    const d = new Diarizer(t)
    t.mark('x', 0)
    t.mark('y', 10_000)
    t.mark(null, 20_000)
    expect(d.speakerFor(null, 0, 5_000)).toBe('Speaker 1')
    expect(d.speakerFor(null, 10_000, 15_000)).toBe('Speaker 2')
    expect(d.speakerFor('x', 0, 1)).toBe('Speaker 1')
    // nobody covered it
    expect(d.speakerFor(null, 50_000, 55_000)).toBe('Speaker 3')
  })
})
