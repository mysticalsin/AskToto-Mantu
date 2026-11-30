import { describe, expect, it } from 'vitest'
import { BIND_MIN_CONFIDENCE, bindClusters, type VoiceSegment } from './align'
import type { SpeakerEvent } from './track'

function seg(cluster: string, startMs: number, endMs: number, channel: 'mic' | 'loopback' = 'loopback'): VoiceSegment {
  return { cluster, startMs, endMs, channel }
}

function eventsFor(name: string, start: number, end: number, confidence = 0.9): SpeakerEvent[] {
  const out: SpeakerEvent[] = []
  for (let t = start; t <= end; t += 200) out.push({ t, name, confidence })
  return out
}

describe('overlap voting', () => {
  it('binds a name after two overlapping segments and ignores a single one', () => {
    const events = eventsFor('Nia Quill', 0, 4_000)
    const one = bindClusters({ segments: [seg('Speaker 1', 0, 2_000)], events })
    expect(one.names['Speaker 1']).toBe('Speaker A')
    const two = bindClusters({
      segments: [seg('Speaker 1', 0, 2_000), seg('Speaker 1', 2_200, 4_000)],
      events
    })
    expect(two.names['Speaker 1']).toBe('Nia Quill')
    expect(two.boundAt['Speaker 1']).toBe(4_000)
  })

  it('refuses a low-confidence overlap', () => {
    const events = eventsFor('Nia Quill', 0, 4_000, BIND_MIN_CONFIDENCE - 0.1)
    const bound = bindClusters({
      segments: [seg('Speaker 1', 0, 2_000), seg('Speaker 1', 2_200, 4_000)],
      events
    })
    expect(bound.names['Speaker 1']).toBe('Speaker A')
  })

  it('keeps the heavier overlap when two clusters claim one name', () => {
    const events = eventsFor('Nia Quill', 0, 6_000)
    const bound = bindClusters({
      segments: [
        seg('Speaker 1', 0, 2_000),
        seg('Speaker 1', 2_200, 4_000),
        seg('Speaker 2', 0, 1_000),
        seg('Speaker 2', 1_200, 2_000)
      ],
      events
    })
    expect(bound.names['Speaker 1']).toBe('Nia Quill')
    expect(bound.names['Speaker 2']).not.toBe('Nia Quill')
  })

  it('breaks an equal vote by the later segment', () => {
    const events = eventsFor('Nia Quill', 0, 10_000)
    const bound = bindClusters({
      segments: [
        seg('Speaker 1', 0, 2_000),
        seg('Speaker 1', 2_500, 4_500),
        seg('Speaker 2', 5_000, 7_000),
        seg('Speaker 2', 7_500, 9_500)
      ],
      events
    })
    expect(bound.names['Speaker 2']).toBe('Nia Quill')
    expect(bound.names['Speaker 1']).toBe('Speaker A')
  })

  it('binds late, when the second segment arrives after the ring', () => {
    const events = eventsFor('Orin Pell', 0, 5_000)
    const early = bindClusters({ segments: [seg('Speaker 2', 0, 2_000)], events })
    expect(early.names['Speaker 2']).toBe('Speaker A')
    const late = bindClusters({
      segments: [seg('Speaker 2', 0, 2_000), seg('Speaker 2', 3_000, 5_000)],
      events
    })
    expect(late.names['Speaker 2']).toBe('Orin Pell')
  })

  it('names the mic channel as the user and does not let it vote', () => {
    const events = eventsFor('Nia Quill', 0, 4_000)
    const bound = bindClusters({
      segments: [
        seg('you', 0, 2_000, 'mic'),
        seg('you', 2_200, 4_000, 'mic'),
        seg('Speaker 1', 0, 2_000),
        seg('Speaker 1', 2_200, 4_000)
      ],
      events,
      userName: 'Quinn Host'
    })
    expect(bound.names.you).toBe('Quinn Host')
    expect(bound.names['Speaker 1']).toBe('Nia Quill')
  })

  it('drops a reversed segment and keeps Speaker N when no ring was seen', () => {
    const bound = bindClusters({
      segments: [seg('Speaker 1', 4_000, 1_000), seg('Speaker 1', 0, 2_000), seg('Speaker 1', 2_200, 4_000)],
      events: []
    })
    expect(bound.indicator).toBe(false)
    expect(bound.names['Speaker 1']).toBeUndefined()
  })

  it('uses roster spelling and will not invent a one-token guess', () => {
    const events = [...eventsFor('Nia Q', 0, 4_000), ...eventsFor('Mute', 0, 4_000)]
    const bound = bindClusters({
      segments: [seg('Speaker 1', 0, 2_000), seg('Speaker 1', 2_200, 4_000)],
      events,
      roster: ['Nia Quill', 'Orin Pell']
    })
    expect(bound.names['Speaker 1']).toBe('Nia Quill')
  })
})

describe('stable anonymous letters', () => {
  const events = eventsFor('Nia Quill', 0, 4_000)
  const both = [seg('Speaker 1', 0, 2_000), seg('Speaker 2', 500, 1_500)]

  it('keeps Speaker B on the second voice after the first voice binds', () => {
    const before = bindClusters({ segments: both, events })
    expect(before.names['Speaker 1']).toBe('Speaker A')
    expect(before.names['Speaker 2']).toBe('Speaker B')
    const after = bindClusters({ segments: [...both, seg('Speaker 1', 2_200, 4_000)], events })
    expect(after.names['Speaker 1']).toBe('Nia Quill')
    expect(after.names['Speaker 2']).toBe('Speaker B')
  })

  it('keeps each letter when three voices bind out of order', () => {
    const ev = [...eventsFor('Nia Quill', 0, 4_000), ...eventsFor('Orin Pell', 5_000, 9_000)]
    const base = [seg('Speaker 1', 0, 1_000), seg('Speaker 2', 1_100, 2_000), seg('Speaker 3', 2_100, 2_900)]
    const third = [seg('Speaker 3', 3_000, 4_000), seg('Speaker 3', 3_100, 3_900)]
    const one = bindClusters({ segments: [...base, ...third], events: ev })
    expect(one.names['Speaker 3']).toBe('Nia Quill')
    expect(one.names['Speaker 1']).toBe('Speaker A')
    expect(one.names['Speaker 2']).toBe('Speaker B')
    const second = [seg('Speaker 1', 5_000, 6_500), seg('Speaker 1', 7_000, 9_000)]
    const two = bindClusters({ segments: [...base, ...third, ...second], events: ev })
    expect(two.names['Speaker 3']).toBe('Nia Quill')
    expect(two.names['Speaker 1']).toBe('Orin Pell')
    expect(two.names['Speaker 2']).toBe('Speaker B')
  })
})
