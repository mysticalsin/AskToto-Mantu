import { describe, expect, it } from 'vitest'
import type { TranscriptLine } from '@shared/transcript-line'
import type { SpeechProvenanceLimits } from '@shared/meeting-speech-contract'
import {
  inflateSpeechInput,
  linesFromSlabs,
  materializeSpeechValue,
  packSpeechValue,
  prepareSpeechTransfer,
  withInflatedInputOffLoop
} from './line-bytes'
import type { SpeechByteSlabs } from './meeting-speech-protocol'

const limits: SpeechProvenanceLimits = {
  maxRecords: 40,
  maxWords: 400,
  maxFieldBytes: 10_000,
  maxRecordBytes: 20_000,
  maxPayloadBytes: 2_000_000
}

function line(index: number): TranscriptLine {
  const text = index === 0 ? `${'café <tag> '.repeat(400)}` : `Line ${index} <tag> café`
  return {
    speaker: index % 2 === 0 ? 'them' : 'you',
    text,
    t: 1_700_000_000_125 + index * 5_000,
    lang: 'French',
    speech: {
      type: 'segment',
      captureId: '11111111-1111-4111-8111-111111111111',
      captureGeneration: 2,
      sequence: index + 1,
      segment: {
        stream: { generation: 2, track: index % 2 === 0 ? 'system' : 'microphone', epoch: 1 },
        engine: 'deepgram-nova3',
        index: index + 1,
        revision: 1,
        final: true,
        text,
        startMs: index * 5_000,
        endMs: index * 5_000 + 1_000
      },
      languages: ['fr', 'en'],
      words: [{ text: 'café', language: 'fr', startMs: index * 5_000, endMs: index * 5_000 + 500 }]
    }
  }
}

describe('transferable speech bytes', () => {
  it('round-trips lines and a decoded meeting through transferable slabs', async () => {
    const lines = Array.from({ length: 30 }, (_, index) => line(index))
    const prepared = await prepareSpeechTransfer('render', lines, limits, limits.maxPayloadBytes)
    const slabs = (prepared.input as { lineSlabs: SpeechByteSlabs }).lineSlabs
    expect(slabs.length).toBeGreaterThan(1)
    expect(prepared.transfers).toHaveLength(slabs.length)
    const streamed = (await linesFromSlabs(slabs)) as TranscriptLine[]
    const inflated = inflateSpeechInput('render', prepared.input) as TranscriptLine[]
    const offLoop = (await withInflatedInputOffLoop({ operation: 'render', input: prepared.input })) as {
      input: TranscriptLine[]
    }
    expect(streamed).toEqual(lines)
    expect(inflated).toEqual(lines)
    expect(offLoop.input).toEqual(lines)
    const clocks = lines.map((_, index) => `00:00:${String(index).padStart(2, '0')}`)
    const decoded = {
      ok: true as const,
      status: 'valid' as const,
      publicMarkdown: 'café <tag> '.repeat(2_000),
      lines,
      clocks
    }
    expect(await materializeSpeechValue('decode', packSpeechValue('decode', decoded))).toEqual(decoded)
  })

  it('round-trips a multi-byte document without joining it on the sender', async () => {
    const text = 'café <tag> '.repeat(2_000)
    const prepared = await prepareSpeechTransfer('project', text, limits, limits.maxPayloadBytes)
    const slabs = (prepared.input as { textSlabs: SpeechByteSlabs }).textSlabs
    expect(slabs.length).toBeGreaterThan(1)
    expect(inflateSpeechInput('project', prepared.input)).toBe(text)
    const offLoop = (await withInflatedInputOffLoop({ operation: 'project', input: prepared.input })) as {
      input: string
    }
    expect(offLoop.input).toBe(text)
    await expect(materializeSpeechValue('project', slabs)).resolves.toBe(text)
  })

  it('rejects a huge sparse line list before framing it', async () => {
    const small: SpeechProvenanceLimits = {
      maxRecords: 4,
      maxWords: 4,
      maxFieldBytes: 1_024,
      maxRecordBytes: 4_096,
      maxPayloadBytes: 8_192
    }
    await expect(prepareSpeechTransfer('render', new Array(1_000_000), small, 16_384)).rejects.toThrow('limit')
  })
})
