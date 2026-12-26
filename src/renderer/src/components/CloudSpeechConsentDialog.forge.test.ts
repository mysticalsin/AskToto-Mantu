import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { Track } from '@shared/contracts/speech'
import { cloudSpeechLiveClause } from './CloudSpeechConsentDialog'
import {
  InfrastructureError,
  withInfraRetry
} from '../../../main/features/components/speech-pack/packaged-verifier-harness'

const subsets: Track[][] = [[], ['microphone'], ['system'], ['microphone', 'system'], ['system', 'microphone']]

describe('cloud speech consent clause', () => {
  it('has no skip or xfail in this file', () => {
    const src = readFileSync(new URL('./CloudSpeechConsentDialog.forge.test.ts', import.meta.url), 'utf8')
    expect(src).not.toMatch(/\b(?:it|test|describe)\.skip\b|\bxit\(|\bxdescribe\(|\bit\.todo\(|\.fails\(/)
  })

  it('counts a timeout as an infrastructure error after one retry', async () => {
    let calls = 0
    await expect(
      withInfraRetry(async () => {
        calls += 1
        await new Promise((resolve) => setTimeout(resolve, 30))
      }, 5)
    ).rejects.toBeInstanceOf(InfrastructureError)
    expect(calls).toBe(2)
  })

  it('never says audio twice, for every track subset', () => {
    for (const tracks of subsets) {
      expect(cloudSpeechLiveClause(tracks).toLowerCase()).not.toContain('audio audio')
    }
  })

  it('keeps a single audio word at the microphone and system boundaries', () => {
    expect(cloudSpeechLiveClause(['microphone'])).toBe('microphone audio')
    expect(cloudSpeechLiveClause(['system'])).toBe('system audio')
    expect(cloudSpeechLiveClause(['microphone', 'system'])).toBe('microphone and system audio')
    expect(cloudSpeechLiveClause([])).toBe('audio')
  })
})
