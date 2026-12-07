import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { mayDispatchCompanionAsrHost } from './asr-companion-host'

describe('mayDispatchCompanionAsrHost', () => {
  it('allows one unpinned Whisper probe on a full package and nothing else', () => {
    expect(mayDispatchCompanionAsrHost({ profile: 'full', liveEngine: 'whisper', languagePinned: false })).toBe(true)
    expect(mayDispatchCompanionAsrHost({ profile: 'full', liveEngine: 'whisper', languagePinned: true })).toBe(false)
    expect(mayDispatchCompanionAsrHost({ profile: 'full', liveEngine: 'parakeet', languagePinned: false })).toBe(false)
    expect(mayDispatchCompanionAsrHost({ profile: 'full', liveEngine: 'apple', languagePinned: false })).toBe(false)
    expect(mayDispatchCompanionAsrHost({ profile: 'full', liveEngine: 'cloud', languagePinned: false })).toBe(false)
  })

  it('never loads a second host on the lean path', () => {
    for (const liveEngine of ['whisper', 'parakeet', 'apple', 'cloud']) {
      expect(mayDispatchCompanionAsrHost({ profile: 'lean', liveEngine, languagePinned: false })).toBe(false)
    }
  })
})

describe('listen hot path', () => {
  const listen = readFileSync(join(__dirname, './listen-decode-pump.ts'), 'utf8')

  it('both companion call sites go through the gate', () => {
    const calls = listen.match(/mayDispatchCompanionAsrHost\(/g) ?? []
    expect(calls.length).toBeGreaterThanOrEqual(2)
  })
})
