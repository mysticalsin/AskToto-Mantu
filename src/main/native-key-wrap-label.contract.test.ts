import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const read = (...parts: string[]): string => readFileSync(join(__dirname, ...parts), 'utf8')

describe('production timing labels are not named after test doubles', () => {
  it('the key-wrap timing is native-key-wrap, never a mock label', () => {
    const transcripts = read('transcripts.ts')
    const host = read('infra', 'process', 'meeting-speech-host.ts')
    expect(transcripts).toContain("reportMeetingSpeechTiming('native-key-wrap'")
    expect(host).toContain("'native-key-wrap'")
    expect(transcripts).not.toMatch(/mock-native-key-wrap/)
    expect(host).not.toMatch(/mock-native-key-wrap/)
  })
})
