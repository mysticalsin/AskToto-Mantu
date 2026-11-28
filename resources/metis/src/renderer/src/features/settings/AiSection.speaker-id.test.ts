import { describe, expect, it } from 'vitest'
import { speakerIdDesc } from './AiSection'

describe('speaker identification copy', () => {
  it('names the missing microphone and does not mention voice data', () => {
    expect(speakerIdDesc(true)).toBe('No microphone was found, so speakers cannot be labeled.')
    expect(speakerIdDesc(true)).not.toContain('Voice data')
    expect(speakerIdDesc(false)).toContain('Voice data never leaves this device.')
  })
})
