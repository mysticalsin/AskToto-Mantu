import { describe, expect, it, vi } from 'vitest'
import { readModuleSource } from '../../../test-helpers/module-source'
import { QUIET_POLICY_POLL_MS, startQuietPolicyPoll } from './quiet-policy-poll'

function harness(visibility: 'visible' | 'hidden' = 'visible') {
  const windowListeners = new Map<string, () => void>()
  const documentListeners = new Map<string, () => void>()
  let settingsListener: (() => void) | null = null
  const doc = {
    visibilityState: visibility,
    addEventListener: vi.fn((type: string, fn: () => void) => documentListeners.set(type, fn)),
    removeEventListener: vi.fn((type: string, fn: () => void) => {
      if (documentListeners.get(type) === fn) documentListeners.delete(type)
    })
  }
  const win = {
    addEventListener: vi.fn((type: string, fn: () => void) => windowListeners.set(type, fn)),
    removeEventListener: vi.fn((type: string, fn: () => void) => {
      if (windowListeners.get(type) === fn) windowListeners.delete(type)
    })
  }
  return {
    doc,
    win,
    windowListeners,
    documentListeners,
    settings: () => settingsListener?.(),
    subscribeSettings: (cb: () => void) => {
      settingsListener = cb
      return () => {
        if (settingsListener === cb) settingsListener = null
      }
    }
  }
}

describe('startQuietPolicyPoll', () => {
  it('polls every 15s while visible and not every second', () => {
    vi.useFakeTimers()
    try {
      const refresh = vi.fn()
      const env = harness()
      const stop = startQuietPolicyPoll(refresh, {
        window: env.win,
        document: env.doc,
        subscribeSettings: env.subscribeSettings
      })
      expect(QUIET_POLICY_POLL_MS).toBe(15_000)
      expect(refresh).toHaveBeenCalledTimes(1)
      vi.advanceTimersByTime(1_000)
      expect(refresh).toHaveBeenCalledTimes(1)
      vi.advanceTimersByTime(QUIET_POLICY_POLL_MS - 1_000)
      expect(refresh).toHaveBeenCalledTimes(2)
      env.windowListeners.get('focus')?.()
      expect(refresh).toHaveBeenCalledTimes(3)
      env.settings()
      expect(refresh).toHaveBeenCalledTimes(4)
      stop()
      vi.advanceTimersByTime(QUIET_POLICY_POLL_MS)
      env.windowListeners.get('focus')?.()
      env.settings()
      expect(refresh).toHaveBeenCalledTimes(4)
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not poll while hidden, and refreshes once when the window is shown again', () => {
    vi.useFakeTimers()
    try {
      const refresh = vi.fn()
      const env = harness('hidden')
      startQuietPolicyPoll(refresh, {
        window: env.win,
        document: env.doc,
        subscribeSettings: env.subscribeSettings
      })
      expect(refresh).toHaveBeenCalledTimes(1)
      vi.advanceTimersByTime(QUIET_POLICY_POLL_MS * 4)
      env.windowListeners.get('focus')?.()
      expect(refresh).toHaveBeenCalledTimes(1)
      env.doc.visibilityState = 'visible'
      env.documentListeners.get('visibilitychange')?.()
      expect(refresh).toHaveBeenCalledTimes(2)
      vi.advanceTimersByTime(QUIET_POLICY_POLL_MS)
      expect(refresh).toHaveBeenCalledTimes(3)
      env.doc.visibilityState = 'hidden'
      env.documentListeners.get('visibilitychange')?.()
      const shown = refresh.mock.calls.length
      vi.advanceTimersByTime(QUIET_POLICY_POLL_MS * 2)
      expect(refresh).toHaveBeenCalledTimes(shown)
    } finally {
      vi.useRealTimers()
    }
  })

  it('is the poll OverlayToasts uses', () => {
    const overlay = readModuleSource(__dirname, '../components/OverlayToasts').text
    expect(overlay).toMatch(/startQuietPolicyPoll\(/)
    expect(overlay).not.toMatch(/setInterval\(refresh, 1000\)/)
    expect(overlay).toMatch(/onMeetingPhaseChanged/)
  })

  it('refreshes as soon as the meeting phase changes, and stops with the poll', () => {
    const refresh = vi.fn()
    let meeting: (() => void) | null = null
    const env = harness()
    const stop = startQuietPolicyPoll(refresh, {
      window: env.win,
      document: env.doc,
      subscribeSettings: env.subscribeSettings,
      subscribeMeeting: (cb) => {
        meeting = cb
        return () => {
          if (meeting === cb) meeting = null
        }
      }
    })
    expect(refresh).toHaveBeenCalledTimes(1)
    meeting?.()
    expect(refresh).toHaveBeenCalledTimes(2)
    stop()
    expect(meeting).toBeNull()
  })
})
