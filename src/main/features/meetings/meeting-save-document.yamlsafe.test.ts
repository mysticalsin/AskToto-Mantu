import { describe, expect, it } from 'vitest'
import type { SaveMeeting } from '@shared/ipc'
import { readMeetingFields } from './meeting-document'
import { buildMeetingSaveDocument } from './meeting-save-document'

const STARTED = 1_700_000_000_000

/** Line breaks already named by the meeting YAML tests (CR, LF, CRLF) plus the Unicode
 *  separators those sanitizer tests group with them (U+2028, U+2029, U+0085). */
const LINE_BREAKS = [
  ['carriage return', '\r'],
  ['line feed', '\n'],
  ['CRLF', '\r\n'],
  ['line separator', '\u2028'],
  ['paragraph separator', '\u2029'],
  ['next line', '\u0085']
] as const

function meeting(mode: string): SaveMeeting {
  return { title: 'Weekly sync', mode, startedAt: STARTED, lines: [], recap: '' }
}

function document(breakChar: string): string {
  return buildMeetingSaveDocument({
    meeting: meeting(`call${breakChar}X`),
    title: `Weekly${breakChar}X`,
    mode: `general${breakChar}X`,
    started: STARTED,
    durationMin: (`12${breakChar}injected: yes`) as unknown as number,
    participants: ['You'],
    tags: [`pricing${breakChar}X`],
    summaryOnly: false,
    transcript: ''
  })
}

describe('METIS-61240-G2 YAML-safe duration', () => {
  it.each(LINE_BREAKS)(
    'keeps a %s out of duration, the heading, and the other YAML scalars',
    (_name, breakChar) => {
      const doc = document(breakChar)
      expect(doc).not.toMatch(/\r|\u0085|\u2028|\u2029/)
      const fields = readMeetingFields(doc)
      expect(fields.duration_min).toBe('0')
      expect(fields.injected).toBeUndefined()
      expect(fields.title).toBe('Weekly X')
      expect(fields.mode).toBe('general X')
      expect(fields.topics).toBe('pricing X')
      expect(fields.status).toBe('ready-for-followup')
      expect(doc.split('\n').filter((line) => line.startsWith('# '))).toEqual(['# Weekly X'])
      expect(doc).toContain('· call X · 0 min · Métis_')
    }
  )

  it('writes a finite duration as a plain YAML number and leaves quotes in the heading', () => {
    const doc = buildMeetingSaveDocument({
      meeting: { ...meeting('general'), durationMs: 1_500 },
      title: 'Say "hi"',
      mode: 'general',
      started: STARTED,
      durationMin: 12,
      participants: ['You'],
      tags: ['pricing'],
      summaryOnly: false,
      transcript: ''
    })
    const fields = readMeetingFields(doc)
    expect(fields.duration_min).toBe('12')
    expect(fields.duration_ms).toBe('1500')
    expect(fields.title).toBe('Say "hi"')
    expect(doc.split('\n').filter((line) => line.startsWith('# '))).toEqual(['# Say "hi"'])
    expect(doc).toContain('· general · 12 min · Métis_')
  })
})
