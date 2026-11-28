import { describe, expect, it } from 'vitest'
import { audioChoiceLine } from './AudioTab'

describe('Listen to choice lines', () => {
  it('names a missing microphone or speaker instead of describing a capture that cannot run', () => {
    const none = { input: 0, output: 0 }
    expect(audioChoiceLine('both', 'Needs a microphone and this computer’s speaker output', none)).toBe(
      'No microphone or speaker was found.'
    )
    expect(audioChoiceLine('system', 'Uses this computer’s speaker output', none)).toBe('No speaker was found.')
    expect(audioChoiceLine('mic', 'Needs a microphone', none)).toBe('No microphone was found.')
  })

  it('keeps the requirement while the device list is still unknown or the devices are present', () => {
    expect(audioChoiceLine('system', 'Uses this computer’s speaker output', null)).toBe(
      'Uses this computer’s speaker output'
    )
    expect(audioChoiceLine('mic', 'Needs a microphone', { input: 1, output: 0 })).toBe('Needs a microphone')
    expect(audioChoiceLine('both', 'Needs Mic + Screen Recording', { input: 1, output: 1 })).toBe(
      'Needs Mic + Screen Recording'
    )
  })
})
