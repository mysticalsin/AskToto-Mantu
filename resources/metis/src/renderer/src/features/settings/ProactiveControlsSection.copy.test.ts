import { describe, expect, it } from 'vitest'
import {
  PROACTIVE_CONTROLS_COPY,
  automaticCardsNote,
  automaticCardsSelectDisabled,
  questionsChoiceDisabled,
  shownInterruptionMode
} from './ProactiveControlsSection'

describe('When Métis speaks up copy', () => {
  it('has no section description', () => {
    expect(PROACTIVE_CONTROLS_COPY).not.toHaveProperty('desc')
  })

  it('disables a question in the room when no microphone is connected', () => {
    expect(questionsChoiceDisabled(true)).toBe(true)
    expect(questionsChoiceDisabled(false)).toBe(false)
    expect(shownInterruptionMode('questions', true)).toBe('manual')
    expect(shownInterruptionMode('questions', false)).toBe('questions')
    expect(shownInterruptionMode('manual', true)).toBe('manual')
    expect(automaticCardsSelectDisabled({ locked: false, noMic: true })).toBe(true)
    expect(automaticCardsSelectDisabled({ locked: false, noMic: false })).toBe(false)
    expect(automaticCardsSelectDisabled({ locked: true, noMic: false })).toBe(true)
  })

  it('keeps the mode labels', () => {
    expect(PROACTIVE_CONTROLS_COPY.modes.manual.label).toBe('Only when I ask')
    expect(PROACTIVE_CONTROLS_COPY.modes.questions.label).toBe('When someone asks a question')
  })

  it('keeps what each mode does, including the question limit', () => {
    expect(PROACTIVE_CONTROLS_COPY.modes.manual.desc.length).toBeGreaterThan(0)
    expect(PROACTIVE_CONTROLS_COPY.modes.questions.desc).toMatch(/6 per 10 minutes/)
  })

  it('bounds the question budget at 6 per 10 minutes and does not restate modes in the title or label', () => {
    expect(PROACTIVE_CONTROLS_COPY.modes.questions.desc).toMatch(/(?<!\d)6 per 10 minutes(?!\d)/)
    expect(PROACTIVE_CONTROLS_COPY.modes.questions.desc).not.toMatch(/\b(?:[0-5]|[7-9]|\d{2,}) per \d+ minutes\b/)
    expect(PROACTIVE_CONTROLS_COPY.modes.manual.desc).not.toMatch(/\d+ per \d+ minutes/)
    const sectionLevel = `${PROACTIVE_CONTROLS_COPY.title}\n${PROACTIVE_CONTROLS_COPY.label}`
    expect(sectionLevel).not.toContain(PROACTIVE_CONTROLS_COPY.modes.manual.label)
    expect(sectionLevel).not.toContain(PROACTIVE_CONTROLS_COPY.modes.questions.label)
    expect(sectionLevel).not.toContain(PROACTIVE_CONTROLS_COPY.modes.manual.desc)
    expect(sectionLevel).not.toContain(PROACTIVE_CONTROLS_COPY.modes.questions.desc)
    expect(sectionLevel).not.toMatch(/6 per 10 minutes/)
  })

  it('does not promise automatic cards when nobody can be heard or no AI can answer', () => {
    expect(automaticCardsNote({ mode: 'questions', noMic: null, canAnswer: true })).toBe(
      'Checking whether a microphone is connected.'
    )
    expect(automaticCardsNote({ mode: 'questions', noMic: null, canAnswer: true })).not.toMatch(/6 per 10 minutes/)
    expect(automaticCardsNote({ mode: 'questions', noMic: true, canAnswer: false })).toBe(
      'No microphone was found, so a question in the room cannot start a card. The menu shows Only when I ask until a microphone is connected.'
    )
    expect(automaticCardsNote({ mode: 'questions', noMic: false, canAnswer: false })).toBe(
      'No AI is connected, so automatic cards stay off.'
    )
    expect(automaticCardsNote({ mode: 'questions', noMic: false, canAnswer: true })).toMatch(/6 per 10 minutes/)
    expect(automaticCardsNote({ mode: 'manual', noMic: true, canAnswer: false })).toBe(
      PROACTIVE_CONTROLS_COPY.modes.manual.desc
    )
  })
})
