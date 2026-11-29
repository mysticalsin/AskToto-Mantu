import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { speakerIdDesc } from './AiSection'

describe('speaker identification copy', () => {
  it('names the missing microphone and does not mention voice data', () => {
    expect(speakerIdDesc(true)).toBe('No microphone was found, so speakers cannot be labeled.')
    expect(speakerIdDesc(true)).not.toContain('Voice data')
    expect(speakerIdDesc(null)).toBe('Checking whether a microphone is connected.')
    expect(speakerIdDesc(null)).not.toContain('Voice data')
    expect(speakerIdDesc(false)).toContain('Voice data never leaves this device.')
  })

  it('shows the sentence on the page, not only in a hint', () => {
    const src = readFileSync(new URL('./AiSection.tsx', import.meta.url), 'utf8')
    const start = src.indexOf('label="Speaker identification (beta)"')
    const row = src.slice(start, start + 500)
    expect(row).toContain('{speakerIdDesc(noMic)}')
    expect(row).not.toContain('desc={speakerIdDesc')
  })
})
