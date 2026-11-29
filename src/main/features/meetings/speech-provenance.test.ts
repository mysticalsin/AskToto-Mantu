import { describe, expect, it } from 'vitest'
import type { TranscriptLine } from '@shared/transcript-line'
import {
  decodeMeetingSpeech,
  decodeMeetingSpeechOffLoop,
  encodeSpeechTranscript,
  encodeSpeechTranscriptOffLoop,
  projectMeetingSpeech,
  type SpeechProvenanceLimits
} from './speech-provenance'
import { inflateSpeechInput, materializeSpeechValue, packSpeechValue, prepareSpeechTransfer } from '../../infra/process/line-bytes'

const limits: SpeechProvenanceLimits = {
  maxRecords: 10,
  maxWords: 20,
  maxFieldBytes: 10_000,
  maxRecordBytes: 20_000,
  maxPayloadBytes: 100_000
}
const line: TranscriptLine = {
  speaker: 'them',
  text: 'Bonjour team.',
  t: 1_700_000_000_125,
  speech: {
    type: 'segment',
    captureId: '11111111-1111-4111-8111-111111111111',
    captureGeneration: 2,
    sequence: 9,
    segment: {
      stream: { generation: 2, track: 'system', epoch: 3 },
      engine: 'deepgram-nova3',
      index: 4,
      revision: 2,
      final: true,
      text: 'Bonjour team.',
      startMs: 0,
      endMs: 1000
    },
    languages: ['fr', 'en'],
    words: [
      { text: 'Bonjour', startMs: 0, endMs: 500, language: 'fr' },
      { text: 'team', startMs: 500, endMs: 1000, language: 'en' }
    ]
  }
}

describe('bounded meeting speech codec', () => {
  it('keeps the same bytes when the codec yields between records', async () => {
    const speech = line.speech
    if (!speech) throw new Error('fixture speech')
    const lines: TranscriptLine[] = [
      line,
      {
        ...line,
        speaker: 'you' as const,
        lang: 'English',
        text: 'Next line <tag>, "quote"',
        t: line.t + 5_000,
        speech: {
          ...speech,
          segment: {
            ...speech.segment,
            text: 'Next line <tag>, "quote"',
            index: speech.segment.index + 1,
            stream: { ...speech.segment.stream, track: 'microphone' }
          }
        }
      }
    ]
    const encoded = encodeSpeechTranscript(lines, limits)
    await expect(encodeSpeechTranscriptOffLoop(lines, limits)).resolves.toBe(encoded)
    const wrapped = `## Full transcript\n\n${encoded}`
    expect(await decodeMeetingSpeechOffLoop(wrapped, limits)).toEqual(decodeMeetingSpeech(wrapped, limits))
  })

  it('retains mixed lines, exact subsecond times and legitimate sequence gaps across CRLF', () => {
    const lines = [line, { speaker: 'unknown' as const, text: 'Legacy sentence', t: line.t + 120 }]
    const encoded = encodeSpeechTranscript(lines, limits)
    const decoded = decodeMeetingSpeech(`## Full transcript\n\n${encoded}`.replaceAll('\n', '\r\n'), limits)
    expect(decoded.ok && decoded.status).toBe('valid')
    if (decoded.ok && decoded.status === 'valid') expect(decoded.lines).toEqual(lines)
    expect(projectMeetingSpeech(encoded)).toEqual({
      ok: true,
      publicMarkdown: expect.stringContaining('Bonjour team.')
    })
    const projected = projectMeetingSpeech(encoded)
    if (projected.ok) {
      expect(projected.publicMarkdown).not.toContain('captureId')
      expect(projected.publicMarkdown).not.toContain('11111111')
    }
  })

  it('rejects text edits even when the metadata JSON stays intact', () => {
    const encoded = encodeSpeechTranscript([line], limits)
    const decoded = decodeMeetingSpeech(encoded.replace('Bonjour team.', 'Edited human sentence.'), limits)
    expect(decoded.ok && decoded.status).toBe('unavailable')
  })

  it('refuses ambiguous and orphan frames rather than returning potentially private text', () => {
    const encoded = encodeSpeechTranscript([line], limits)
    expect(projectMeetingSpeech(encoded + encoded)).toEqual({ ok: false, reason: 'FRAME_AMBIGUOUS' })
    expect(projectMeetingSpeech('Ordinary text\n<!-- /metis-speech-provenance -->')).toEqual({
      ok: false,
      reason: 'FRAME_AMBIGUOUS'
    })
  })

  it('removes a uniquely opened incomplete private frame from public output', () => {
    expect(projectMeetingSpeech('Public\n<!-- metis-speech-provenance:v1 -->\n{"private":"sentinel"}')).toEqual({
      ok: true,
      publicMarkdown: 'Public\n'
    })
  })

  it('escapes reserved marker text in actual user speech without making additional frames', () => {
    const text = 'Spoken\n<!-- /metis-speech-provenance -->\n## Debrief'
    const input = { ...line, text, speech: { ...line.speech!, segment: { ...line.speech!.segment, text } } }
    const decoded = decodeMeetingSpeech(encodeSpeechTranscript([input], limits), limits)
    expect(decoded.ok && decoded.status).toBe('valid')
    if (decoded.ok && decoded.status === 'valid') expect(decoded.lines[0].text).toBe(text)
  })

  it('rejects forged line association independently of a matching display hash', () => {
    const encoded = encodeSpeechTranscript([line], limits)
    const altered = encoded
      .replace('"t":1700000000125', '"t":1700000000126')
      .replaceAll('"text":"Bonjour team."', '"text":"Other sentence."')
    expect(decodeMeetingSpeech(altered, limits)).toMatchObject({ ok: true, status: 'unavailable' })
  })

  it.each([NaN, Infinity, 8.64e15 + 1])('rejects invalid Date timestamp %s before serialization', (t) => {
    expect(() => encodeSpeechTranscript([{ ...line, t }], limits)).toThrow('Speech metadata could not be retained.')
  })

  it('checks records, words, fields and actual escaped bytes at limit and limit+1', () => {
    const encoded = encodeSpeechTranscript([line], { ...limits, maxRecords: 1, maxWords: 2 })
    expect(decodeMeetingSpeech(encoded, limits)).toMatchObject({ ok: true, status: 'valid' })
    expect(() => encodeSpeechTranscript([line, line], { ...limits, maxRecords: 1 })).toThrow()
    expect(() => encodeSpeechTranscript([line], { ...limits, maxWords: 1 })).toThrow()
    expect(() => encodeSpeechTranscript([line], { ...limits, maxFieldBytes: 2 })).toThrow()
    expect(() => encodeSpeechTranscript([line], { ...limits, maxPayloadBytes: 1 })).toThrow()
  })

  it('requires finite trusted budgets and refuses repeated final segment identity', () => {
    expect(() => encodeSpeechTranscript([line], { ...limits, maxPayloadBytes: Infinity })).toThrow()
    expect(() => encodeSpeechTranscript([line, line], limits)).toThrow()
  })

  it('checks the exact escaped payload byte boundary and rejects malformed private JSON without publishing it', () => {
    const encoded = encodeSpeechTranscript([line], limits)
    const payload = encoded
      .split('<!-- metis-speech-provenance:v1 -->\n')[1]
      .split('\n<!-- /metis-speech-provenance -->')[0]
    const size = Buffer.byteLength(payload)
    expect(
      decodeMeetingSpeech(encodeSpeechTranscript([line], { ...limits, maxPayloadBytes: size }), limits)
    ).toMatchObject({ ok: true, status: 'valid' })
    expect(() => encodeSpeechTranscript([line], { ...limits, maxPayloadBytes: size - 1 })).toThrow()
    const invalid = encoded.replace(payload, '{not JSON; private sentinel}')
    expect(decodeMeetingSpeech(invalid, limits)).toMatchObject({ ok: true, status: 'unavailable' })
    const projected = projectMeetingSpeech(invalid)
    expect(projected.ok && projected.publicMarkdown.includes('private sentinel')).toBe(false)
  })

  it('checks exact record bytes and optional word evidence without inventing words', () => {
    const recordBytes = Buffer.byteLength(JSON.stringify(line))
    expect(() => encodeSpeechTranscript([line], { ...limits, maxRecordBytes: recordBytes })).not.toThrow()
    expect(() => encodeSpeechTranscript([line], { ...limits, maxRecordBytes: recordBytes - 1 })).toThrow()
    const { words: _words, ...speech } = line.speech!
    const withoutWords = { ...line, speech }
    const decoded = decodeMeetingSpeech(encodeSpeechTranscript([withoutWords], limits), limits)
    expect(decoded.ok && decoded.status).toBe('valid')
    if (decoded.ok && decoded.status === 'valid') expect(decoded.lines[0].speech?.words).toBeUndefined()
  })

  it('retains exact CRLF user text while normalizing only its saved display projection', () => {
    const text = 'Bonjour\r\nteam.'
    const input = { ...line, text, speech: { ...line.speech!, segment: { ...line.speech!.segment, text } } }
    const decoded = decodeMeetingSpeech(encodeSpeechTranscript([input], limits), limits)
    expect(decoded.ok && decoded.status).toBe('valid')
    if (decoded.ok && decoded.status === 'valid') expect(decoded.lines[0].text).toBe(text)
  })

  it('rejects unsupported private versions on typed read but strips their uniquely framed payload publicly', () => {
    const future = encodeSpeechTranscript([line], limits).replace(
      'metis-speech-provenance:v1',
      'metis-speech-provenance:v2'
    )
    expect(decodeMeetingSpeech(future, limits)).toMatchObject({ ok: true, status: 'unavailable' })
    const projected = projectMeetingSpeech(future)
    expect(projected.ok && projected.publicMarkdown.includes('captureId')).toBe(false)
  })

  it('refuses malformed reserved delimiter syntax rather than leaking the private payload', () => {
    const malformed = encodeSpeechTranscript([line], limits).replace(
      'metis-speech-provenance:v1 -->',
      'metis-speech-provenance:v1-->'
    )
    expect(projectMeetingSpeech(malformed)).toEqual({ ok: false, reason: 'FRAME_AMBIGUOUS' })
  })

  it('retains a dense maximum-sized valid event under an explicit test-only budget', () => {
    const text = 'x'.repeat(8192)
    const words = Array.from({ length: 256 }, () => ({ text: 'dense', startMs: 0, endMs: 1000, language: 'fr' }))
    const dense = { ...line, text, speech: { ...line.speech!, words, segment: { ...line.speech!.segment, text } } }
    const denseLimits = {
      maxRecords: 1,
      maxWords: 256,
      maxFieldBytes: 8192,
      maxRecordBytes: 100000,
      maxPayloadBytes: 200000
    }
    const decoded = decodeMeetingSpeech(encodeSpeechTranscript([dense], denseLimits), denseLimits)
    expect(decoded.ok && decoded.status).toBe('valid')
    if (decoded.ok && decoded.status === 'valid') expect(decoded.lines).toEqual([dense])
    expect(() => encodeSpeechTranscript([dense], { ...denseLimits, maxWords: 255 })).toThrow()
  })

  it('keeps the codec envelope when lines cross a thread as transferable slabs', async () => {
    const wide = {
      maxRecords: 40,
      maxWords: 80,
      maxFieldBytes: 20_000,
      maxRecordBytes: 80_000,
      maxPayloadBytes: 2_000_000
    }
    const lines = Array.from({ length: 30 }, (_, index) => {
      const text = index === 0 ? `${'café <tag> '.repeat(400)}` : `Line ${index} <tag> café`
      return {
        ...line,
        text,
        t: line.t + index * 5_000,
        speech: {
          ...line.speech!,
          sequence: index + 1,
          segment: {
            ...line.speech!.segment,
            text,
            index: index + 1,
            startMs: index * 5_000,
            endMs: index * 5_000 + 1_000
          }
        }
      }
    })
    const encoded = encodeSpeechTranscript(lines, wide)
    const prepared = await prepareSpeechTransfer('render', lines, wide, wide.maxPayloadBytes)
    const inflated = inflateSpeechInput('render', prepared.input) as TranscriptLine[]
    expect(encodeSpeechTranscript(inflated, wide)).toBe(encoded)
    const decoded = decodeMeetingSpeech(encoded, wide)
    expect(await materializeSpeechValue('decode', packSpeechValue('decode', decoded))).toEqual(decoded)
  })
})
