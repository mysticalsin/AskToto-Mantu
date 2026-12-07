import { describe, expect, it } from 'vitest'
import {
  acceptSpeakerCorrection,
  anonymousSpeakerLabel,
  canonicalSpokenName,
  isAnonymousSpeakerName,
  meetingPeople,
  rewriteSpeakerVoice,
  speakerChoices
} from './speaker-screen-names'

describe('spoken names', () => {
  it('keeps roster and people spelling and drops chrome and guesses', () => {
    expect(canonicalSpokenName('Nia Q', ['Nia Quill', 'Orin Pell'], [])).toBe('Nia Quill')
    expect(canonicalSpokenName('Orin P', [], ['Orin Pell'])).toBe('Orin Pell')
    expect(canonicalSpokenName('Mute', ['Nia Quill'], [])).toBeNull()
    expect(canonicalSpokenName('Nia', ['Nia Quill', 'Nia Moss'], [])).toBeNull()
    expect(canonicalSpokenName('Quinn Host', [], [])).toBe('Quinn Host')
    expect(isAnonymousSpeakerName('Speaker A')).toBe(true)
    expect(isAnonymousSpeakerName('Speaker 1')).toBe(true)
    expect(isAnonymousSpeakerName('Speaker separation is warming up')).toBe(true)
    expect(isAnonymousSpeakerName('Nia Quill')).toBe(false)
  })

  it('accepts a clicked given name and refuses chrome, labels, and the operator key', () => {
    expect(acceptSpeakerCorrection('Nia')).toBe('Nia')
    expect(acceptSpeakerCorrection('Mute')).toBeNull()
    expect(acceptSpeakerCorrection('You')).toBeNull()
    expect(acceptSpeakerCorrection('Speaker 1')).toBeNull()
    expect(acceptSpeakerCorrection('Speaker A')).toBeNull()
    expect(acceptSpeakerCorrection('person@example.com')).toBeNull()
    expect(acceptSpeakerCorrection('__operator__')).toBeNull()
  })

  it('offers other real names and rewrites only the clicked voice', () => {
    expect(speakerChoices(['Speaker 1', 'Nia Quill', 'Orin Pell', 'Nia Quill'], 'Speaker 1')).toEqual([
      'Nia Quill',
      'Orin Pell'
    ])
    expect(anonymousSpeakerLabel(0)).toBe('Speaker A')
    expect(anonymousSpeakerLabel(26)).toBe('Speaker 27')
    expect(meetingPeople(['Speaker A', 'Nia Quill', 'Them'])).toEqual(['Nia Quill'])
    const lines = [
      { name: 'Speaker 1', nameState: 'suggested' },
      { name: 'Orin Pell', nameState: 'suggested' }
    ]
    const next = rewriteSpeakerVoice(lines, 'Speaker 1', 'Nia Quill')
    expect(next[0]).toEqual({ name: 'Nia Quill', nameState: 'corrected-by-user' })
    expect(next[1]).toEqual(lines[1])
    expect(rewriteSpeakerVoice(lines, 'Speaker 1', 'Mute')).toBe(lines)
  })
})
