import { describe, expect, it } from 'vitest'
import type { SaveMeeting } from '@shared/ipc'
import { readMeetingFields } from './meeting-document'
import { buildMeetingSaveDocument } from './meeting-save-document'

const STARTED = 1_700_000_000_000

/** The line endings a YAML duration must refuse. CRLF stays a line ending and is covered separately. */
const BREAKS = [
  ['carriage return', '\r'],
  ['line separator', '\u2028']
] as const

function meeting(): SaveMeeting {
  return { title: 'Weekly sync', mode: 'general', startedAt: STARTED, lines: [], recap: '' }
}

describe('YAML duration line breaks', () => {
  it.each(BREAKS)('rejects a %s inside duration_min and duration_ms', (_name, breakChar) => {
    const text =
      '---\n' +
      'type: meeting-transcript\n' +
      `duration_min: 12${breakChar}injected: yes\n` +
      `duration_ms: 1500${breakChar}x\n` +
      'status: ready-for-followup\n' +
      '---\n'
    const fields = readMeetingFields(text)
    expect(fields.duration_min).toBeUndefined()
    expect(fields.duration_ms).toBeUndefined()
    expect(fields.injected).toBeUndefined()
    expect(fields.type).toBe('meeting-transcript')
    expect(fields.status).toBe('ready-for-followup')
  })

  it('rejects a leading paragraph separator, vertical tab, or form feed before a YAML duration', () => {
    for (const breakChar of ['\u2029', '\v', '\f']) {
      const text = `---\nduration_min:${breakChar}12\nduration_ms: ${breakChar}1500\n---\n`
      const fields = readMeetingFields(text)
      expect(fields.duration_min).toBeUndefined()
      expect(fields.duration_ms).toBeUndefined()
    }
  })

  it.each(BREAKS)('rejects a leading %s before a YAML duration', (_name, breakChar) => {
    const text = `---\nduration_min:${breakChar}12\nduration_ms: ${breakChar}1500\n---\n`
    const fields = readMeetingFields(text)
    expect(fields.duration_min).toBeUndefined()
    expect(fields.duration_ms).toBeUndefined()
  })

  it.each(BREAKS)('rejects a trailing %s on a YAML duration', (_name, breakChar) => {
    const text = `---\nduration_min: 12${breakChar} \nduration_ms: 1500${breakChar} \n---\n`
    const fields = readMeetingFields(text)
    expect(fields.duration_min).toBeUndefined()
    expect(fields.duration_ms).toBeUndefined()
  })

  it('does not let a later broken duration replace a clean one', () => {
    const text = '---\nduration_min: 12\nduration_min: 5\u2028injected: yes\n---\n'
    const fields = readMeetingFields(text)
    expect(fields.duration_min).toBe('12')
    expect(fields.injected).toBeUndefined()
  })

  it('keeps a later clean duration after an earlier broken one', () => {
    const text = '---\nduration_min: 12\rinjected: yes\nduration_min: 3\n---\n'
    const fields = readMeetingFields(text)
    expect(fields.duration_min).toBe('3')
    expect(fields.injected).toBeUndefined()
  })

  it('still reads a CRLF duration as a number and keeps the next field', () => {
    const text = '---\r\ntype: meeting-transcript\r\nduration_min: 12\r\nduration_ms: 1500\r\ninjected: yes\r\n---\r\n'
    expect(readMeetingFields(text)).toEqual({
      type: 'meeting-transcript',
      duration_min: '12',
      duration_ms: '1500',
      injected: 'yes'
    })
  })

  it.each(BREAKS)('does not write a %s into a duration', (_name, breakChar) => {
    const doc = buildMeetingSaveDocument({
      meeting: meeting(),
      title: 'Weekly sync',
      mode: 'general',
      started: STARTED,
      durationMin: `12${breakChar}injected: yes` as unknown as number,
      participants: ['You'],
      tags: [],
      summaryOnly: false,
      transcript: ''
    })
    expect(doc).not.toMatch(/duration_min:[^\n]*[\r\u2028]/)
    expect(doc).not.toMatch(/[\r\u2028]/)
    const fields = readMeetingFields(doc)
    expect(fields.duration_min).toBe('0')
    expect(fields.injected).toBeUndefined()
    expect(fields.status).toBe('ready-for-followup')
    // Head classifies mode "general" as "meeting" before it writes the heading.
    expect(doc).toContain('· meeting · 0 min · Métis_')
  })

  it('writes a non-finite duration as zero', () => {
    for (const durationMin of [Number.NaN, Number.POSITIVE_INFINITY]) {
      const doc = buildMeetingSaveDocument({
        meeting: meeting(),
        title: 'Weekly sync',
        mode: 'general',
        started: STARTED,
        durationMin,
        participants: ['You'],
        tags: [],
        summaryOnly: false,
        transcript: ''
      })
      expect(doc).toContain('duration_min: 0\n')
      expect(doc).not.toContain('NaN')
      expect(doc).not.toContain('Infinity')
    }
  })

  it('writes a finite duration as a plain YAML number', () => {
    const doc = buildMeetingSaveDocument({
      meeting: { ...meeting(), durationMs: 1_500 },
      title: 'Weekly sync',
      mode: 'general',
      started: STARTED,
      durationMin: 12,
      participants: ['You'],
      tags: [],
      summaryOnly: false,
      transcript: ''
    })
    const fields = readMeetingFields(doc)
    expect(fields.duration_min).toBe('12')
    expect(fields.duration_ms).toBe('1500')
    expect(doc).toContain('duration_min: 12\n')
    expect(doc).toContain('duration_ms: 1500\n')
    expect(doc).toContain('· meeting · 12 min · Métis_')
  })
})
