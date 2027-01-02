import { describe, expect, it } from 'vitest'
import { reviewSpeakerLabel } from './speaker-summary'

describe("the app's own note line", () => {
  it('is not counted as a speaker', () => {
    const spoken = [{ speaker: 'you' as const, name: 'Ana', text: 'hello there', t: 1 }]
    const note = { speaker: 'unknown' as const, name: 'Note', text: 'Part of this meeting is missing.', t: 2 }
    expect(reviewSpeakerLabel([...spoken, note])).toBe(reviewSpeakerLabel(spoken))
  })
})
