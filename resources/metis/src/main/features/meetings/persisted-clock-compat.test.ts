import { describe, expect, it } from 'vitest'
import type { TranscriptLine } from '@shared/transcript-line'
import { buildMeetingSaveDocument } from './meeting-save-document'
import { encodeSpeechTranscript, type SpeechProvenanceLimits } from './speech-provenance'
import { readLegacyTranscript } from './legacy-transcript'
import { formatTranscript } from './transcript-format'

/**
 * Reader logic copied from 514c24b9.
 * legacy-transcript.ts line 22, and speech-provenance.ts lines 14 and 235.
 * A clock must be HH:MM:SS. A `.mmm` suffix does not match, so that line is dropped.
 * The speech frame is unavailable when any clock fails the same pattern.
 */
const CLOCK_AT_514C24B9 = /^(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d$/
const LINE_AT_514C24B9 =
  /^\*\*\[(\d{2}:\d{2}:\d{2})\] (?:Them|You|Speaker(?: \d+)?)(?: \([^)]*\))?:\*\* (.+)$/gm

function linesReadBy514c24b9(text: string): { clock: string; text: string }[] {
  const body = text.match(/^## Full transcript[\r\n]+([\s\S]*)$/m)?.[1] ?? text
  const lines: { clock: string; text: string }[] = []
  for (const match of body.matchAll(LINE_AT_514C24B9)) lines.push({ clock: match[1], text: match[2].trim() })
  return lines
}

function speechFrameRejectedBy514c24b9(text: string): boolean {
  const clocks = [...text.matchAll(/\*\*\[([^\]]+)\]/g)].map((match) => match[1])
  return clocks.some((clock) => !CLOCK_AT_514C24B9.test(clock))
}

const limits: SpeechProvenanceLimits = {
  maxRecords: 8,
  maxWords: 20,
  maxFieldBytes: 10_000,
  maxRecordBytes: 20_000,
  maxPayloadBytes: 100_000
}

const start = new Date(2026, 1, 2, 10, 0, 0, 0).getTime()

function plainLines(): TranscriptLine[] {
  return [
    { t: start, speaker: 'you', text: 'Start.' },
    { t: start + 500, speaker: 'them', text: 'Half a second later.' }
  ]
}

function speechLine(): TranscriptLine {
  return {
    speaker: 'them',
    text: 'Bonjour team.',
    t: start + 125,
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
}

function documentWrittenByThisBuild(lines: TranscriptLine[], transcript = formatTranscript(lines)): string {
  return buildMeetingSaveDocument({
    meeting: { title: 'Synthetic', mode: 'meeting', startedAt: start, lines, recap: '' },
    title: 'Synthetic',
    mode: 'meeting',
    started: start,
    durationMin: 1,
    participants: ['You', 'Them'],
    tags: [],
    summaryOnly: false,
    transcript
  })
}

describe('514c24b9 can read a file written by this build', () => {
  it('loads every plain line, with the whole-second clock', () => {
    const lines = plainLines()
    const doc = documentWrittenByThisBuild(lines)
    const clocks = [...doc.matchAll(/\*\*\[([^\]]+)\]/g)].map((match) => match[1])
    expect(clocks.every((clock) => CLOCK_AT_514C24B9.test(clock))).toBe(true)
    expect(linesReadBy514c24b9(doc).map((line) => line.text)).toEqual(lines.map((line) => line.text))
    expect(speechFrameRejectedBy514c24b9(doc)).toBe(false)
  })

  it('loads a speech line whose public clock stays HH:MM:SS', () => {
    const lines = [speechLine()]
    const doc = documentWrittenByThisBuild(lines, encodeSpeechTranscript(lines, limits))
    expect(speechFrameRejectedBy514c24b9(doc)).toBe(false)
    expect(linesReadBy514c24b9(doc).map((line) => line.text)).toEqual(['Bonjour team.'])
  })

  it('the same check kills a clock that contains milliseconds', () => {
    const mutant = documentWrittenByThisBuild(plainLines()).replace(
      '**[10:00:00] Them:** Half a second later.',
      '**[10:00:00.500] Them:** Half a second later.'
    )
    expect(linesReadBy514c24b9(mutant).map((line) => line.text)).toEqual(['Start.'])
    expect(speechFrameRejectedBy514c24b9(mutant)).toBe(true)
  })
})

describe('this build reads a file written by 514c24b9', () => {
  it('loads whole-second lines when offset_ms is absent', () => {
    const fixture = [
      '---',
      'type: meeting-transcript',
      'date: 2026-02-02T15:00:00.000Z',
      'duration_min: 1',
      '---',
      '',
      '# Older notes',
      '',
      '## Full transcript',
      '',
      '**[10:00:00] You:** Saved on the old build.',
      '',
      '**[10:00:01] Them:** Still whole seconds.',
      ''
    ].join('\n')
    const read = readLegacyTranscript(fixture, start)
    expect(read.map((line) => line.text)).toEqual(['Saved on the old build.', 'Still whole seconds.'])
    expect(read[1].t - read[0].t).toBe(1000)
  })
})

describe('a 500 ms line round-trips without changing the clock', () => {
  it('restores the 500 ms offset from the additive field', () => {
    const doc = documentWrittenByThisBuild(plainLines())
    const clocks = [...doc.matchAll(/\*\*\[([^\]]+)\]/g)].map((match) => match[1])
    expect(clocks.every((clock) => CLOCK_AT_514C24B9.test(clock))).toBe(true)
    const read = readLegacyTranscript(doc, start)
    expect(read.map((line) => line.text)).toEqual(['Start.', 'Half a second later.'])
    expect(read[1].t - read[0].t).toBe(500)
  })
})
