import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

describe('the mode of a running meeting', () => {
  it('is not chosen by words quoted from the transcript', () => {
    const app = readFileSync(new URL('./App.tsx', import.meta.url), 'utf8')
    expect(app).toContain("const liveTitle = (): string => ''")
    expect(app).toContain('recapMode: savedRecapMode(meetingRunMode()),')
  })
})
