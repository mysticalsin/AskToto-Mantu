import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname } from 'node:path'
import vm from 'node:vm'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { detectLanguage } from '@shared/lang-id'
import { TRANSCRIPT_LINE_KEYS, TranscriptLineSchema } from '@shared/transcript-line'
import { measuredDurationMs } from '@shared/meeting-duration'
import { serializeSpeechRoute } from '@shared/speech-route'
import { readLegacyTranscript } from './legacy-transcript'
import { parse, serialize, setMeetingField } from './meeting-document'
import { buildMeetingSaveDocument } from './meeting-save-document'
import {
  decodeMeetingSpeech,
  encodeSpeechTranscript,
  escapeSpeechMarkers,
  type SpeechProvenanceLimits
} from './speech-provenance'
import { formatTranscriptWithClocks, sanitizeSpeakerName } from './transcript-format'
import { savedRevisionFrontmatter } from './transcript-checkpoint-binding'

/** A mutant applies offset_ms even when it belongs to a different clock second. */
function mutantAppliesInconsistent(clockMs: number, offset: number): number {
  return Math.floor(clockMs / 1000) * 1000 + (offset % 1000)
}

const start = new Date(2026, 1, 2, 10, 0, 5, 0).getTime()

function meeting(offsetLines: string[], transcript: string): string {
  return ['---', 'type: meeting-transcript', ...offsetLines, '---', '', '## Full transcript', '', transcript, ''].join(
    '\n'
  )
}

describe('stale offset_ms is not applied', () => {
  it('ignores an offset whose seconds do not match the clock, unlike a mutant that applies it', () => {
    const text = meeting(['offset_ms: [500]'], '**[10:00:05] You:** Edited by an old app.')
    const read = readLegacyTranscript(text, start)
    const mutant = mutantAppliesInconsistent(read[0].t, 500)
    expect(read[0].t % 1000).toBe(0)
    expect(read[0].t).not.toBe(mutant)
  })

  it('an old transcript edit that keeps offset_ms does not move the new clock', () => {
    const kept = meeting(['offset_ms: [500]'], '**[10:00:05] You:** The old app rewrote this line and left the field.')
    const read = readLegacyTranscript(kept, start)
    expect(read[0].text).toContain('old app')
    expect(new Date(read[0].t).getSeconds()).toBe(5)
    expect(read[0].t % 1000).toBe(0)
  })
})

describe('malformed offset_ms falls back without throwing', () => {
  const clock = '**[10:00:00] You:** Hello.'

  it.each([
    ['non-numeric', 'offset_ms: [nope]'],
    ['negative', 'offset_ms: [-5]'],
    ['non-array', 'offset_ms: 500'],
    ['duplicate key', 'offset_ms: [500]\noffset_ms: [0]'],
    ['out-of-range', 'offset_ms: [1000]'],
    ['NaN', 'offset_ms: [NaN]'],
    ['fraction', 'offset_ms: [1.5]'],
    ['hex', 'offset_ms: [0x10]'],
    ['exponent', 'offset_ms: [1e2]']
  ])('%s', (_name, field) => {
    const text = meeting(field.split('\n'), clock)
    expect(() => readLegacyTranscript(text, start)).not.toThrow()
    expect(readLegacyTranscript(text, start)[0].t % 1000).toBe(0)
  })

  it('an empty segment is not coerced to zero', () => {
    const text = meeting(['offset_ms: [500,]'], '**[10:00:00] You:** One.\n\n**[10:00:00] Them:** Two.')
    const read = readLegacyTranscript(text, start)
    expect(read[0].t % 1000).toBe(0)
    expect(read[1].t % 1000).toBe(0)
  })

  it('a count mismatch leaves every clock unchanged', () => {
    const text = meeting(['offset_ms: [500]'], '**[10:00:00] You:** One.\n\n**[10:00:00] Them:** Two.')
    const read = readLegacyTranscript(text, start)
    expect(read).toHaveLength(2)
    expect(read.every((line) => line.t % 1000 === 0)).toBe(true)
  })

  it('a matching offset is not applied when the count differs', () => {
    const when = new Date(2026, 1, 2, 0, 12, 34, 0).getTime()
    const text = meeting(['offset_ms: [754500]'], '**[00:12:34] You:** One.\n\n**[00:12:34] Them:** Two.')
    const read = readLegacyTranscript(text, when)
    expect(read).toHaveLength(2)
    expect(read[0].t % 1000).toBe(0)
    expect(read[1].t % 1000).toBe(0)
  })

  it('a scalar offset that matches the clock falls back to whole seconds', () => {
    const when = new Date(2026, 1, 2, 0, 12, 34, 0).getTime()
    const text = meeting(['offset_ms: 754500'], '**[00:12:34] You:** Mark.')
    expect(() => readLegacyTranscript(text, when)).not.toThrow()
    expect(readLegacyTranscript(text, when)[0].t % 1000).toBe(0)
  })
})

describe('setMeetingField keeps offset_ms', () => {
  it('a title edit leaves the field in place', () => {
    const text = meeting(['offset_ms: [754500]'], '**[00:12:34] You:** Mark.')
    const doc = parse(text)
    expect(doc).not.toBeNull()
    if (!doc) return
    const written = serialize(setMeetingField(doc, 'title', '"Renamed"'))
    expect(written).toContain('offset_ms: [754500]')
    expect(written).toContain('title: "Renamed"')
  })
})

describe('full offset matches total clock seconds', () => {
  const started = new Date(2026, 1, 2, 0, 12, 34, 0).getTime()
  const clock = '**[00:12:34] You:** Mark.'

  function at(field: string, when = started, body = clock) {
    const text = meeting([field], body)
    expect(() => readLegacyTranscript(text, when)).not.toThrow()
    return readLegacyTranscript(text, when)
  }

  it('00:12:34 with 754500 restores .500', () => {
    expect(at('offset_ms: [754500]')[0].t % 1000).toBe(500)
  })

  it('00:12:34 with 754999 restores .999', () => {
    expect(at('offset_ms: [754999]')[0].t % 1000).toBe(999)
  })

  it('755000 falls back to :34', () => {
    const line = at('offset_ms: [755000]')[0]
    expect(line.t % 1000).toBe(0)
    expect(new Date(line.t).getMinutes()).toBe(12)
    expect(new Date(line.t).getSeconds()).toBe(34)
  })

  it('753999 falls back to :34', () => {
    const line = at('offset_ms: [753999]')[0]
    expect(line.t % 1000).toBe(0)
    expect(new Date(line.t).getSeconds()).toBe(34)
  })

  it('an offset from another hour is not applied to the same minute and second', () => {
    expect(at('offset_ms: [36754500]')[0].t % 1000).toBe(0)
  })

  it('accepts 99999999 on the matching line', () => {
    const when = new Date(2026, 1, 2, 0, 0, 0, 0).getTime()
    const read = at('offset_ms: [99999999]', when, '**[27:46:39] You:** Cap.')
    expect(read).toHaveLength(1)
    expect(read[0].t % 1000).toBe(999)
  })

  it('a 9-digit value falls back without throwing', () => {
    const when = new Date(2026, 1, 2, 0, 0, 0, 0).getTime()
    const read = at('offset_ms: [100000500]', when, '**[27:46:40] You:** Over.')
    expect(read).toHaveLength(1)
    expect(read[0].t % 1000).toBe(0)
  })

  it.each([
    ['empty', 'offset_ms: []'],
    ['plus', 'offset_ms: [+1]'],
    ['minus', 'offset_ms: [-1]'],
    ['exponent', 'offset_ms: [1e3]'],
    ['hex', 'offset_ms: [0x1]'],
    ['fraction', 'offset_ms: [1.5]'],
    ['leading space', 'offset_ms: [ 754500]'],
    ['trailing space', 'offset_ms: [754500 ]'],
    ['inner space', 'offset_ms: [754 500]'],
    ['arabic-indic digits', 'offset_ms: [١]'],
    ['fullwidth digits', 'offset_ms: [１]']
  ])('%s falls back', (_name, field) => {
    const when = field.includes('754') ? started : new Date(2026, 1, 2, 0, 0, 0, 0).getTime()
    const body = field.includes('754') ? clock : '**[00:00:00] You:** Hello.'
    const line = at(field, when, body)[0]
    expect(line.t % 1000).toBe(0)
  })

  it('a stale offset on one line keeps the other lines milliseconds', () => {
    const read = at('offset_ms: [754500,754500]', started, '**[00:12:34] You:** First.\n\n**[00:12:35] Them:** Second.')
    expect(read[0].t % 1000).toBe(500)
    expect(read[1].t % 1000).toBe(0)
    expect(new Date(read[1].t).getSeconds()).toBe(35)
  })
})

describe('a valid speech frame ignores forged offset_ms', () => {
  it('keeps the speech line time and does not apply the frontmatter offset', () => {
    const started = new Date(2026, 1, 2, 10, 0, 0, 0).getTime()
    const speech = {
      speaker: 'them' as const,
      text: 'Bonjour team.',
      t: started + 125,
      speech: {
        type: 'segment' as const,
        captureId: '11111111-1111-4111-8111-111111111111',
        captureGeneration: 2,
        sequence: 9,
        segment: {
          stream: { generation: 2 as const, track: 'system' as const, epoch: 3 },
          engine: 'deepgram-nova3' as const,
          index: 4,
          revision: 2,
          final: true as const,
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
    const body = buildMeetingSaveDocument({
      meeting: { title: 'Synthetic', mode: 'meeting', startedAt: started, lines: [speech], recap: '' },
      title: 'Synthetic',
      mode: 'meeting',
      started,
      durationMin: 1,
      participants: ['Them'],
      tags: [],
      summaryOnly: false,
      transcript: encodeSpeechTranscript([speech], limits)
    }).replace(/offset_ms: \[[^\]]*\]/, 'offset_ms: [999]')
    const decoded = decodeMeetingSpeech(body, limits)
    expect(decoded.ok && decoded.status).toBe('valid')
    if (decoded.ok && decoded.status === 'valid') expect(decoded.lines[0].t).toBe(started + 125)
  })
})

const HISTORY_BLOB = '514c24b9:resources/metis/src/main/features/meetings/meeting-document.ts'

/** CI keeps this history at /agent/repos/Metis. A factory export finds the same blob by walking up. */
function historyCwd(): string {
  const candidates: string[] = []
  if (existsSync('/agent/repos/Metis')) candidates.push('/agent/repos/Metis')
  let dir = __dirname
  for (let i = 0; i < 12; i += 1) {
    candidates.push(dir)
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  for (const cwd of candidates) {
    try {
      execFileSync('git', ['cat-file', '-e', HISTORY_BLOB], { cwd, stdio: 'ignore' })
      return cwd
    } catch {
      /* this directory cannot see the historical blob */
    }
  }
  throw new Error(`git cannot see ${HISTORY_BLOB} from this tree`)
}

function sourceAt(path: string): string {
  return execFileSync('git', ['show', `514c24b9:${path}`], {
    cwd: historyCwd(),
    encoding: 'utf8'
  })
}

function loadOld(path: string, requireImpl: (id: string) => unknown): Record<string, unknown> {
  const js = ts.transpileModule(sourceAt(path), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, strict: false }
  }).outputText
  const module = { exports: {} as Record<string, unknown> }
  vm.runInNewContext(js, {
    exports: module.exports,
    module,
    require: requireImpl,
    Buffer,
    console
  })
  return module.exports
}

const limits: SpeechProvenanceLimits = {
  maxRecords: 8,
  maxWords: 20,
  maxFieldBytes: 10_000,
  maxRecordBytes: 20_000,
  maxPayloadBytes: 100_000
}

describe('514c24b9 code reads a file from this build', () => {
  it('loads every line, and a full old rewrite falls back to whole seconds', () => {
    const started = new Date(2026, 1, 2, 10, 0, 0, 0).getTime()
    const lines = [
      { t: started, speaker: 'you' as const, text: 'Start.' },
      { t: started + 500, speaker: 'them' as const, text: 'Half a second later.' }
    ]
    const speech = {
      speaker: 'them' as const,
      text: 'Bonjour team.',
      t: started + 125,
      speech: {
        type: 'segment' as const,
        captureId: '11111111-1111-4111-8111-111111111111',
        captureGeneration: 2,
        sequence: 9,
        segment: {
          stream: { generation: 2 as const, track: 'system' as const, epoch: 3 },
          engine: 'deepgram-nova3' as const,
          index: 4,
          revision: 2,
          final: true as const,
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
    const plain = buildMeetingSaveDocument({
      meeting: { title: 'Synthetic', mode: 'meeting', startedAt: started, lines, recap: '' },
      title: 'Synthetic',
      mode: 'meeting',
      started,
      durationMin: 1,
      participants: ['You', 'Them'],
      tags: [],
      summaryOnly: false,
      transcript: encodeSpeechTranscript([speech], limits)
    })

    const fields = loadOld('resources/metis/src/main/features/meetings/meeting-document.ts', () => {
      throw new Error('meeting-document has no imports')
    })
    const readMeetingFields = fields.readMeetingFields as (text: string) => Record<string, string>
    const setMeetingField = fields.setMeetingField as (
      doc: { lines: string[]; eol: '\n'; body: string },
      key: string,
      value: string | null
    ) => { lines: string[] }
    const parse = fields.parse as (text: string) => { lines: string[]; eol: '\n'; body: string }
    expect(readMeetingFields(plain).offset_ms).toBeDefined()
    const edited = setMeetingField(parse(plain), 'title', '"Renamed"')
    expect(edited.lines.some((line) => line.startsWith('offset_ms:'))).toBe(true)

    const legacy = loadOld('resources/metis/src/main/features/meetings/legacy-transcript.ts', (id) => {
      if (id === '@shared/lang-id') return { detectLanguage }
      throw new Error(id)
    })
    const readOld = legacy.readLegacyTranscript as (text: string, startedAt?: number) => { text: string; t: number }[]
    const oldLines = readOld(plain, started)
    expect(oldLines.map((line) => line.text)).toEqual(['Bonjour team.'])

    const speechOld = loadOld('resources/metis/src/main/features/meetings/speech-provenance.ts', (id) => {
      if (id === 'node:crypto') return require('node:crypto')
      if (id === '@shared/transcript-line') return { TRANSCRIPT_LINE_KEYS, TranscriptLineSchema }
      if (id === './transcript-format') return { formatTranscriptWithClocks, sanitizeSpeakerName }
      throw new Error(id)
    })
    const decode = speechOld.decodeMeetingSpeech as (
      text: string,
      limits?: SpeechProvenanceLimits
    ) => {
      ok: boolean
      status?: string
    }
    const decoded = decode(plain, limits)
    expect(decoded.ok && decoded.status).not.toBe('unavailable')

    const oldSave = loadOld('resources/metis/src/main/features/meetings/meeting-save-document.ts', (id) => {
      if (id === '@shared/meeting-duration') return { measuredDurationMs }
      if (id === '@shared/speech-route') return { serializeSpeechRoute }
      if (id === './speech-provenance') return { escapeSpeechMarkers }
      if (id === './transcript-checkpoint-binding') return { savedRevisionFrontmatter }
      throw new Error(id)
    })
    const buildOld = oldSave.buildMeetingSaveDocument as typeof buildMeetingSaveDocument
    const rewritten = buildOld({
      meeting: {
        title: 'Synthetic',
        mode: 'meeting',
        startedAt: started,
        lines: oldLines.map((line) => ({ t: line.t, speaker: 'unknown' as const, text: line.text })),
        recap: ''
      },
      title: 'Synthetic',
      mode: 'meeting',
      started,
      durationMin: 1,
      participants: ['Them'],
      tags: [],
      summaryOnly: false,
      transcript: oldLines.map((line) => `**[10:00:00] Speaker:** ${line.text}`).join('\n\n')
    })
    expect(rewritten).not.toContain('offset_ms:')
    const reread = readLegacyTranscript(rewritten, started)
    expect(reread.every((line) => line.t % 1000 === 0)).toBe(true)
  })
})
