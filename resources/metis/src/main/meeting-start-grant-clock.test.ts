import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  MEETING_START_ACTION,
  MeetingStartActivationAuthority,
  monotonicGrantNow,
  type MeetingStartActivationState
} from './meeting-start-activation-authority'

const state = (): MeetingStartActivationState => ({
  mainWebContentsId: 7,
  mainFrameId: '1:2',
  isWindowVisible: true,
  isAuthenticated: true,
  isStartAllowed: true,
  currentUrl: 'app://metis/index.html',
  context: { authSessionGeneration: 1, contextRevision: 1 }
})

const frame = {
  webContentsId: 7,
  frameId: '1:2',
  isTopFrame: true,
  url: 'app://metis/index.html'
}

describe('meeting-start grant clock', () => {
  it('has no skip or xfail in this file', () => {
    const src = readFileSync(new URL('./meeting-start-grant-clock.test.ts', import.meta.url), 'utf8')
    expect(src).not.toMatch(/\b(?:it|test|describe)\.skip\b|\bxit\(|\bxdescribe\(|\bit\.todo\(/)
  })

  it('uses a monotonic clock for expiry, so a wall-clock jump does not consume the grant', () => {
    const authoritySrc = readFileSync(new URL('./meeting-start-activation-authority.ts', import.meta.url), 'utf8')
    expect(authoritySrc).toMatch(/performance\.now|hrtime/)
    expect(authoritySrc).not.toMatch(/now \?\? Date\.now/)
    const indexSrc = readFileSync(new URL('./index.ts', import.meta.url), 'utf8')
    const ctor = indexSrc.slice(indexSrc.indexOf('new MeetingStartActivationAuthority'), indexSrc.indexOf('commandMicActivationAuthority'))
    expect(ctor).toMatch(/monotonicGrantNow|performance\.now|hrtime/)
    let mono = 1_000
    const realNow = Date.now
    Date.now = () => 10_000_000_000
    try {
      const authority = new MeetingStartActivationAuthority({ state, now: () => mono })
      expect(authority.mint(frame, MEETING_START_ACTION)).toBe(true)
      expect(authority.consume(frame, MEETING_START_ACTION)).toBe(true)
    } finally {
      Date.now = realNow
    }
    expect(Number.isFinite(monotonicGrantNow())).toBe(true)
  })
})
