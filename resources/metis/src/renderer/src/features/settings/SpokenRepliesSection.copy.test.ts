import { describe, expect, it } from 'vitest'
import { SPOKEN_REPLIES_COPY } from './SpokenRepliesSection'

/** The privacy promise from main, shortened without changing what it promises. */
const PRIVACY_PROMISE = 'Nothing is copied or sent anywhere.'

/** The two helper sentences that used to sit under the title and the switch. */
const REMOVED_HELPER_SENTENCES = [
  'Métis can read its answers aloud with a voice installed on this computer. The text always stays on screen, and nothing is copied or sent anywhere.',
  'Asking a new question, holding the voice shortcut or pressing Stop silences it at once.'
] as const

describe('spoken replies settings copy (METIS-SIMPLE-04)', () => {
  it('keeps the shorter privacy promise, has no toggleDesc, keeps the title, and keeps the unavailable line', () => {
    expect(SPOKEN_REPLIES_COPY.desc).toBe(PRIVACY_PROMISE)
    expect(SPOKEN_REPLIES_COPY).not.toHaveProperty('toggleDesc')
    expect(SPOKEN_REPLIES_COPY.title).toBe('Spoken replies')
    expect(SPOKEN_REPLIES_COPY.unavailable).toMatch(/Answers stay on screen/)
  })

  it('does not leave either helper sentence on another key, including as a prefix', () => {
    const values = Object.values(SPOKEN_REPLIES_COPY)
    for (const sentence of REMOVED_HELPER_SENTENCES) {
      expect(values, sentence).not.toContain(sentence)
      expect(
        values.some((value) => value.startsWith(sentence.slice(0, 24))),
        sentence.slice(0, 24)
      ).toBe(false)
    }
    expect(values.every((value) => value.trim().length > 0)).toBe(true)
    expect(SPOKEN_REPLIES_COPY.toggleLabel).toBe('Read answers aloud')
    expect(SPOKEN_REPLIES_COPY.meeting).toMatch(/Answers stay on screen/)
    expect(SPOKEN_REPLIES_COPY.managed).toBe("Your organization sets this. You can't change it here.")
    expect(SPOKEN_REPLIES_COPY.previewFailed).toBe("Couldn't play the preview. Try again.")
    expect(SPOKEN_REPLIES_COPY.previewButton).toBe('Preview voice')
    expect(SPOKEN_REPLIES_COPY.stopPreviewButton).toBe('Stop preview')
    expect(SPOKEN_REPLIES_COPY.preview).toMatch(/fixed preview remains available/)
  })
})
