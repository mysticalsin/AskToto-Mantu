import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { SPEECH_FILES_MESSAGE } from '@shared/bundle-response'

describe('speech file failure is a retry, not a stuck load', () => {
  const copilot = readFileSync(join(__dirname, '../components/Copilot.tsx'), 'utf8')

  it('uses the specific sentence and a Retry control', () => {
    expect(SPEECH_FILES_MESSAGE).toBe('Speech files did not download. Check your connection and retry.')
    expect(SPEECH_FILES_MESSAGE).not.toMatch(/\u2014/)
    expect(copilot).toContain('SPEECH_FILES_MESSAGE')
    expect(copilot).toMatch(/>\s*Retry\s*</)
  })

  it('does not keep Loading 0% on screen once that failure is known', () => {
    expect(copilot).toMatch(/loading && !speechFilesFailure/)
  })
})
