import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { consentReminderDesc, recordingAcknowledgement, recordingConsentSectionDesc } from './consent-reminder-copy'

describe('consent reminder copy', () => {
  it('keeps the Listen reminder when something can be heard', () => {
    expect(consentReminderDesc(false)).toBe(
      'Show the "other participants are being recorded" reminder every time Listen starts, not once a day.'
    )
  })

  it('does not say the reminder shows when nothing can be heard', () => {
    const text = consentReminderDesc(true)
    expect(text).toBe('No microphone or speaker was found, so the recording reminder cannot show.')
    expect(text).not.toContain('Listen starts')
    expect(text.split(/[.!?]+/).filter((part) => part.trim())).toHaveLength(1)
  })

  it('shows the sentence on the page, not only in a hint', () => {
    const src = readFileSync(new URL('./SettingsRoot.tsx', import.meta.url), 'utf8')
    const start = src.indexOf('label="Require consent reminder"')
    const row = src.slice(start, start + 600)
    expect(row).toContain('{consentReminderDesc(noAudio)}')
    expect(row).not.toContain('desc={consentReminderDesc')
  })

  it('shows the recording acknowledgement on the page, not only in a hint', () => {
    const src = readFileSync(new URL('./SettingsRoot.tsx', import.meta.url), 'utf8')
    const start = src.indexOf('label="I will inform participants before recording"')
    const row = src.slice(start, start + 700)
    expect(row).toContain('{recordingAcknowledgement(noAudio)}')
    expect(row).toContain('<p className="m-0 mt-1 text-[11px] leading-snug')
    expect(recordingAcknowledgement(false)).toBe(
      'Your acknowledgement that you follow company policy and the law when recording.'
    )
    expect(recordingAcknowledgement(true)).toBe(
      'No microphone or speaker was found, so there is no recording to acknowledge.'
    )
    expect(recordingAcknowledgement(true)).not.toContain('when recording')
    expect(recordingConsentSectionDesc(false)).toContain('getting their consent is on you')
    expect(recordingConsentSectionDesc(true)).toBe(
      'No microphone or speaker was found, so there is no consent reminder to show.'
    )
    expect(recordingConsentSectionDesc(true)).not.toContain('getting their consent')
    expect(recordingAcknowledgement(null)).toBe('Checking whether a microphone or speaker is connected.')
    expect(recordingConsentSectionDesc(null)).not.toContain('getting their consent')
    expect(consentReminderDesc(null)).not.toContain('Listen starts')
  })
})
