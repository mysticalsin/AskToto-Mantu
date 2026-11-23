import { describe, expect, it } from 'vitest'
import { meetingLanguageState, observeMeetingLanguage } from './meeting-language-adaptation'

describe('observeMeetingLanguage', () => {
  it('does not lock onto the first confident window', () => {
    const first = observeMeetingLanguage(meetingLanguageState(null), { detected: 'Portuguese' })
    expect(first.changed).toBe(false)
    expect(first.state.language).toBeNull()
    const second = observeMeetingLanguage(first.state, { detected: 'Portuguese' })
    expect(second.changed).toBe(true)
    expect(second.state).toEqual({ language: 'Portuguese', pending: null })
  })

  it('keeps a pending switch across an uncertain window, then adapts', () => {
    let state = meetingLanguageState('French')
    state = observeMeetingLanguage(state, { detected: 'English' }).state
    expect(state).toEqual({ language: 'French', pending: { language: 'English', count: 1 } })
    state = observeMeetingLanguage(state, { detected: null }).state
    expect(state).toEqual({ language: 'French', pending: { language: 'English', count: 1 } })
    const next = observeMeetingLanguage(state, { detected: 'English' })
    expect(next.changed).toBe(true)
    expect(next.state).toEqual({ language: 'English', pending: null })
  })

  it('a return to the current language clears a pending switch', () => {
    const pending = observeMeetingLanguage(meetingLanguageState('French'), { detected: 'English' }).state
    const next = observeMeetingLanguage(pending, { detected: 'French' })
    expect(next.changed).toBe(false)
    expect(next.state).toEqual({ language: 'French', pending: null })
  })

  it('a bilingual turn is one step, and the next confirmation leaves the first language', () => {
    const first = observeMeetingLanguage(meetingLanguageState('French'), { detected: 'English', mixed: true })
    expect(first.changed).toBe(false)
    expect(first.state.pending).toEqual({ language: 'English', count: 1 })
    const second = observeMeetingLanguage(first.state, { detected: 'English', mixed: true })
    expect(second.changed).toBe(true)
    expect(second.state).toEqual({ language: 'English', pending: null })
  })
})
