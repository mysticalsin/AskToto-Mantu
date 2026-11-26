import { describe, expect, it } from 'vitest'
import { FakeSummarizer } from '../fake/fake-transcriber'
import { buildNotes } from './notes'
import type { Summarizer } from './notes'
import type { TranscriptChunk } from '../core/types'

const roster = [
  { id: '1', name: 'Ada Example', isHost: true, isBot: false },
  { id: '2', name: 'Ben Sample', isHost: false, isBot: false },
  { id: '3', name: 'Ben Other', isHost: false, isBot: false },
  { id: 'bot', name: 'Métis notes for Ada Example', isHost: false, isBot: true }
]
const segs: TranscriptChunk[] = [
  { seq: 1, speaker: 'Ben Sample', startMs: 5000, endMs: 10000, text: 'ACTION: ship it' },
  { seq: 0, speaker: 'Ada Example', startMs: 0, endMs: 5000, text: 'Hello team' }
]

describe('notes', () => {
  it('builds three parts with roster-matched owners, from time-ordered segments', async () => {
    const s = new FakeSummarizer()
    const n = await buildNotes(s, segs, roster)
    expect(n.overview).toBe('2 segments from 2 speakers.')
    expect(n.keyPoints).toEqual([{ topic: 'Points from Ada Example', speaker: 'Ada Example', text: 'Hello team' }])
    expect(n.actionItems).toEqual([{ text: 'ship it', owner: 'Ben Sample' }])
  })

  it('null owner when nobody on the roster matches or the name is ambiguous', async () => {
    const custom: Summarizer = {
      async summarize(input) {
        expect(input.rosterNames).toEqual(['Ada Example', 'Ben Sample', 'Ben Other'])
        expect(input.segments.map((x) => x.seq)).toEqual([0, 1])
        return {
          overview: ' ov ',
          keyPoints: [{ topic: ' T ', speaker: 'ada example', text: ' x ' }],
          actionItems: [
            { text: 'a', owner: 'Ada' }, // unique first name
            { text: 'b', owner: 'Ben' }, // ambiguous
            { text: 'c', owner: 'Mallory Stranger' },
            { text: 'd' },
            { text: 'e', owner: 'Métis notes for Ada Example' } // the bot is not an owner
          ]
        }
      }
    }
    const n = await buildNotes(custom, segs, roster)
    expect(n.overview).toBe('ov')
    expect(n.keyPoints[0]).toEqual({ topic: 'T', speaker: 'Ada Example', text: 'x' })
    expect(n.actionItems.map((a) => a.owner)).toEqual(['Ada Example', null, null, null, null])
  })
})
