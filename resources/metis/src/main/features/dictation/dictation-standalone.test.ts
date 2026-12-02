import { describe, expect, it } from 'vitest'
import { INPUT_SESSION_STOP_REASONS } from '@shared/input-session'
import { standaloneStopApplies } from './dictation-standalone'

describe('standaloneStopApplies', () => {
  it('ends a standalone dictation only for what ends the right to dictate', () => {
    const ending = INPUT_SESSION_STOP_REASONS.filter(standaloneStopApplies)
    expect([...ending].sort()).toEqual(['auth-revoked', 'screen-locked', 'shutdown', 'sign-out', 'system-suspend'])
  })

  it('ignores everything about the main window and its lease', () => {
    for (const reason of ['window-hidden', 'renderer-reset', 'owner-replaced', 'arbitration-preempted', 'device-change', 'user-stop', 'cancelled'] as const)
      expect(standaloneStopApplies(reason)).toBe(false)
  })
})
