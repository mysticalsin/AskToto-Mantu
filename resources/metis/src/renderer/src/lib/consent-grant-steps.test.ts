import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  MEETING_START_ACTION,
  MeetingStartActivationAuthority,
  type MeetingStartActivationFrame,
  type MeetingStartActivationState
} from '../../../main/meeting-start-activation-authority'
import { dropsMeetingStartGrant } from './consent'

const state = (): MeetingStartActivationState => ({
  mainWebContentsId: 4,
  mainFrameId: '1:1',
  isWindowVisible: true,
  isAuthenticated: true,
  isStartAllowed: true,
  currentUrl: 'app://metis/index.html',
  context: { authSessionGeneration: 1, contextRevision: 1 }
})

const frame: MeetingStartActivationFrame = {
  webContentsId: 4,
  frameId: '1:1',
  isTopFrame: true,
  url: 'app://metis/index.html'
}

describe('consent does not reuse the Start grant', () => {
  it('revokes the Start grant when the wait opens, and again on decline, cancel, and dismiss', () => {
    let now = 0
    const authority = new MeetingStartActivationAuthority({ state, now: () => now, ttlMs: 10_000 })
    expect(authority.mint(frame, MEETING_START_ACTION)).toBe(true)
    expect(dropsMeetingStartGrant('consent-wait')).toBe(true)
    authority.revokeAll()
    expect(authority.hasPending(frame)).toBe(false)
    expect(authority.mint(frame, MEETING_START_ACTION)).toBe(true)
    now = 1_000
    expect(authority.consume(frame, MEETING_START_ACTION)).toBe(true)
    expect(authority.mint(frame, MEETING_START_ACTION)).toBe(true)
    for (const reason of ['decline', 'cancel', 'dismiss'] as const) {
      expect(dropsMeetingStartGrant(reason)).toBe(true)
      authority.revokeAll()
      expect(authority.hasPending(frame)).toBe(false)
      authority.mint(frame, MEETING_START_ACTION)
    }
  })

  it('App.tsx drops the Start grant on the consent wait, decline, cancel, and dismiss', () => {
    const app = readFileSync(join(__dirname, '../App.tsx'), 'utf8')
    for (const reason of ['consent-wait', 'decline', 'cancel', 'dismiss'] as const) {
      expect(app).toContain(`dropsMeetingStartGrant('${reason}')`)
    }
  })
})
