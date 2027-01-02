import { describe, expect, it } from 'vitest'
import { buildWhisperInitialPrompt } from './asr-vocabulary'

// A speech model primed with "Given Surname" writes the surname when it hears only the given name.
describe('the speech model is never primed with a surname', () => {
  it('gives each known name by its first word only, once', () => {
    expect(buildWhisperInitialPrompt(['Dana Reyes', 'Dana Cole', 'Northwind', 'La Poste'])).toBe(
      'Dana, Northwind, Poste'
    )
  })
})
