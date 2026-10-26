// T-02: audio ingest to transcript, keyed by epoch and seq, speaker attribution from the active-speaker timeline.
import { describe, expect, it } from 'vitest'
import { GUEST, HOST, buildWorld, scriptConversation } from './scenario-kit'

describe.each([
  ['mixed stream (browser style, active-speaker timeline)', false],
  ['per-speaker streams (SDK style)', true]
])('T-02 audio ingest to transcript, %s', (_label, perSpeakerStreams) => {
  it('stores 5 s chunks by (epoch, seq) with correct speakers', async () => {
    const w = buildWorld({ perSpeakerStreams })
    scriptConversation(w, { endAtMs: 60_000 })
    await w.clock.advance(70_000)
    expect((await w.outcome).state).toBe('done')

    const stored = w.lease.session(w.config.meetingKey).chunks
    expect(stored).toHaveLength(10) // Ada 20 s + Ben 20 s + Ada 10 s, in 5 s chunks
    expect(new Set(stored.map((c) => c.epoch))).toEqual(new Set([1]))
    expect(stored.map((c) => c.chunk.seq)).toEqual([...Array(10).keys()])
    for (const { chunk } of stored) expect(chunk.endMs - chunk.startMs).toBe(5_000)

    const bySpeaker = (name: string) => stored.filter((c) => c.chunk.speaker === name).length
    expect(bySpeaker(HOST.name)).toBe(6)
    expect(bySpeaker(GUEST.name)).toBe(4)
    // the tone-to-line script proves the right audio reached the right chunk
    const ben = stored.filter((c) => c.chunk.speaker === GUEST.name).map((c) => c.chunk.text)
    expect(ben[0]).toContain('checklist is nearly ready')
    expect(stored[0].chunk.text).toContain('Welcome everyone')
    // time ordered
    const starts = stored.map((c) => c.chunk.startMs)
    expect([...starts].sort((a, b) => a - b)).toEqual(starts)
  })

  it('attributes a mixed segment to the majority active speaker', async () => {
    const w = buildWorld({ perSpeakerStreams })
    w.provider.participantJoins(0, HOST)
    w.provider.participantJoins(0, GUEST)
    // Ada talks for 4 s then Ben for 1 s inside one 5 s window; Ada holds the majority
    w.provider.speak(HOST.id, 4_000, 8_000, 300)
    w.provider.speak(GUEST.id, 8_000, 9_000, 300)
    w.provider.endMeeting(12_000)
    await w.clock.advance(20_000)
    await w.outcome
    const first = w.lease.chunksFor(w.config.meetingKey)[0]
    expect(first.speaker).toBe(HOST.name)
  })
})

describe('T-02 unknown speaker', () => {
  it('uses "Speaker n" when the active-speaker indicator covers nothing', async () => {
    const w = buildWorld()
    w.provider.participantJoins(0, HOST)
    // Audio from a participant the roster never learned about: the indicator names an id with no roster entry.
    w.provider.speak('p-ghost', 4_000, 9_000, 300)
    w.provider.endMeeting(12_000)
    await w.clock.advance(20_000)
    await w.outcome
    expect(w.lease.chunksFor(w.config.meetingKey)[0].speaker).toBe('Speaker 1')
  })
})
