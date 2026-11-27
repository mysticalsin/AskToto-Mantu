import { describe, expect, it, vi } from 'vitest'
import {
  ALLOW_SCREEN_RECORDING,
  SIGN_IN_TO_CAPTURE,
  SIGN_IN_TO_LISTEN,
  captureFailureSentence,
  captureGate,
  listenGate,
  noticeIfBlocked
} from './action-outcome'
import { readModuleSource } from '../../../test-helpers/module-source'

const signedOut = { configured: true, enforced: true, signedIn: false }

describe('Listen and Capture never end in silence', () => {
  it('says to sign in when a sign-in is required and has not happened', () => {
    expect(listenGate(signedOut)).toBe('Sign in to start listening.')
    expect(captureGate(signedOut)).toBe(SIGN_IN_TO_CAPTURE)
    expect(listenGate({ configured: false, enforced: true, signedIn: false })).toBe(SIGN_IN_TO_LISTEN)
  })
  it('never blocks a signed-in seat, a pass-through install or a status that has not loaded', () => {
    expect(listenGate({ configured: true, enforced: true, signedIn: true })).toBeNull()
    expect(listenGate({ configured: false, enforced: false, signedIn: false })).toBeNull()
    expect(captureGate({ configured: false, signedIn: false })).toBeNull()
    expect(listenGate(null)).toBeNull()
  })
  it('names Screen Recording in one plain sentence when main gave none', () => {
    expect(captureFailureSentence('', true)).toBe(ALLOW_SCREEN_RECORDING)
    expect(ALLOW_SCREEN_RECORDING).toBe('Allow Screen Recording in System Settings to capture.')
    expect(captureFailureSentence('Screen Recording is off.', true)).toBe('Screen Recording is off.')
    expect(captureFailureSentence('', false)).toBeNull()
  })
  it('keeps every sentence plain: one sentence, no em dash', () => {
    for (const s of [SIGN_IN_TO_LISTEN, SIGN_IN_TO_CAPTURE, ALLOW_SCREEN_RECORDING]) {
      expect(s).not.toMatch(/—/)
      expect(s.match(/\./g)).toHaveLength(1)
    }
  })
})

describe('noticeIfBlocked', () => {
  it('says the sentence and reports a block, or stays out of the way', () => {
    const notify = vi.fn()
    expect(noticeIfBlocked(null, notify)).toBe(false)
    expect(notify).not.toHaveBeenCalled()
    expect(noticeIfBlocked(SIGN_IN_TO_LISTEN, notify)).toBe(true)
    expect(notify).toHaveBeenCalledWith('Sign in to start listening.')
  })
})

describe('App wiring', () => {
  const APP = readModuleSource(__dirname, '../App').text.replace(/\r\n/g, '\n')
  it('answers a Listen click that needs sign-in on the notice line the other refusals use', () => {
    expect(APP).toMatch(/if \(noticeIfBlocked\(listenGate\(auth\.status\), setOperatorGateNotice\)\) return\s*\n\s*const refusal = listenOperatorGateNotice\(/)
  })
  it('answers a Capture click that needs sign-in instead of doing nothing', () => {
    const ask = readModuleSource(__dirname, '../features/answer/useAskController').text.replace(/\r\n/g, '\n')
    expect(ask).toMatch(/if \(noticeIfBlocked\(captureGate\(auth\.status\), setOperatorGateNotice\)\) return/)
  })
})
