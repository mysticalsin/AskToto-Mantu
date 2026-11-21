import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

describe('speech-pack boot order', () => {
  it('has no skip or xfail in this file', () => {
    const src = readFileSync(new URL('./speech-pack-boot-order.test.ts', import.meta.url), 'utf8')
    expect(src).not.toMatch(/\b(?:it|test|describe)\.skip\b|\bxit\(|\bxdescribe\(|\bit\.todo\(/)
  })

  it('registers speech-pack IPC before the first onboarding window can ask', () => {
    const src = readFileSync(new URL('./index.ts', import.meta.url), 'utf8')
    const early = src.indexOf('if (onboardingExclusiveLive())')
    expect(early).toBeGreaterThan(-1)
    const earlyWindow = src.indexOf('withBootFirstShowDeferred(createWindow)', early)
    expect(earlyWindow).toBeGreaterThan(early)
    const speech = src.lastIndexOf('startSpeechPackDesktopFromMain', earlyWindow)
    expect(speech).toBeGreaterThan(-1)
    expect(speech).toBeLessThan(earlyWindow)
  })
})
