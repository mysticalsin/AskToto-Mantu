import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { autoRecordMeetingsControl } from './auto-record-copy'

describe('auto record meetings', () => {
  it('says a signed-in calendar can start a recording when something can be heard', () => {
    const row = autoRecordMeetingsControl({ signedIn: true, savedOn: true, managed: false, noAudio: false })
    expect(row.desc).toBe('Starts recording when a calendar meeting begins.')
    expect(row.on).toBe(true)
    expect(row.disabled).toBe(false)
    expect(row.writes).toBe(true)
    expect(row.managedChip).toBe(false)
  })

  it('stays off until Microsoft sign-in, without showing a saved on choice', () => {
    for (const savedOn of [false, true]) {
      const row = autoRecordMeetingsControl({ signedIn: false, savedOn, managed: false, noAudio: false })
      expect(row.desc).toBe('This stays off until Microsoft sign-in is set up below.')
      expect(row.on).toBe(false)
      expect(row.disabled).toBe(true)
      expect(row.writes).toBe(false)
      expect(row.managedChip).toBe(false)
    }
  })

  it('does not say a recording starts before the microphone check finishes', () => {
    const row = autoRecordMeetingsControl({ signedIn: null, savedOn: true, managed: false, noAudio: null })
    expect(row.desc).toBe('Checking whether a microphone or speaker is connected.')
    expect(row.on).toBe(false)
    expect(row.writes).toBe(false)
    expect(row.desc).not.toContain('Starts recording')
  })

  it('does not promise a recording when nothing can be heard', () => {
    const row = autoRecordMeetingsControl({ signedIn: true, savedOn: true, managed: false, noAudio: true })
    expect(row.desc).toBe('No microphone or speaker was found, so a meeting cannot be recorded.')
    expect(row.on).toBe(false)
    expect(row.writes).toBe(false)
    expect(row.managedChip).toBe(false)
    expect(row.desc).not.toMatch(/sign-in/)
  })

  it('names the organisation lock only when the key is managed', () => {
    expect(
      autoRecordMeetingsControl({ signedIn: false, savedOn: true, managed: true, noAudio: true }).managedChip
    ).toBe(true)
  })

  it('keeps one sentence, with no dash', () => {
    for (const row of [
      autoRecordMeetingsControl({ signedIn: false, savedOn: false, managed: false, noAudio: false }),
      autoRecordMeetingsControl({ signedIn: false, savedOn: true, managed: false, noAudio: false }),
      autoRecordMeetingsControl({ signedIn: null, savedOn: false, managed: false, noAudio: false }),
      autoRecordMeetingsControl({ signedIn: true, savedOn: true, managed: false, noAudio: false }),
      autoRecordMeetingsControl({ signedIn: true, savedOn: true, managed: false, noAudio: true })
    ]) {
      expect(row.desc).not.toMatch(/[\u2013\u2014]/)
      expect(row.desc.split(/[.!?]+/).filter((part) => part.trim())).toHaveLength(1)
    }
  })

  it('shows a blocked reason on the page, not only in a hint', () => {
    const src = readFileSync(new URL('./CalendarTab.tsx', import.meta.url), 'utf8')
    const start = src.indexOf('label="Auto record meetings"')
    const row = src.slice(start, start + 700)
    expect(row).toContain('{autoRecord.desc}')
    expect(row).toContain('!autoRecord.writes && !autoRecord.managedChip')
  })
})
