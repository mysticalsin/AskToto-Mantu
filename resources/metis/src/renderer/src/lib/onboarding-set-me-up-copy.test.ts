import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { readText } from '../test-helpers/read-text'

const source = readText(join(__dirname, '../components/OnboardingSetMeUp.tsx'), 'utf8')

describe('Set me up speaks in short lines', () => {
  it('tells the person what is happening without naming an engine', () => {
    expect(source).toContain('Getting Métis ready')
    expect(source).toContain('Downloading the speech model.')
    expect(source).toContain('Métis will sit hidden at the top of your screen, and the coach on the right edge.')
    expect(source).toContain("You'll confirm recording consent before you finish.")
    expect(source).toMatch(/role="progressbar"/)
    expect(source).not.toMatch(/parakeet|whisper|huggingface|nvidia/i)
    expect(source).not.toContain('Setting you up')
  })
})
