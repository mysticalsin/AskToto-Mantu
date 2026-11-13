import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { scheduleOnboardingExitWakeup } from './infra/scheduler/onboarding-exit-wakeup'
import {
  completedOnboardingExitFallbackDecision,
  createCompletedOnboardingExitFallback,
  shouldRecoverCompletedOnboardingExit
} from './onboarding-exit-fallback'

const eligible = {
  sameOverlay: true,
  overlayDestroyed: false,
  onboardingLive: false,
  overlayTransparent: false,
  listeningActive: false,
  audioArmed: false,
  cloudSttActive: false
}

type Overlay = { isDestroyed: () => boolean }

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

/** The real fallback wired like index.ts: the scheduler wakeup on the fake clock, state read at each wakeup. */
function wiredFallback(live: { win: Overlay; listeningActive: boolean }, recover: () => void) {
  return createCompletedOnboardingExitFallback<Overlay, ReturnType<typeof setTimeout>>({
    schedule: scheduleOnboardingExitWakeup,
    cancel: (timer) => clearTimeout(timer),
    delayMs: 5_000,
    readState: (overlay) => ({
      ...eligible,
      sameOverlay: live.win === overlay,
      overlayDestroyed: overlay.isDestroyed(),
      listeningActive: live.listeningActive
    }),
    recover
  })
}

describe('completed onboarding exit fallback', () => {
  it('recovers only the opaque setup window after its durable completion', () => {
    expect(shouldRecoverCompletedOnboardingExit(eligible)).toBe(true)
  })

  it.each([
    'sameOverlay',
    'overlayDestroyed',
    'onboardingLive',
    'overlayTransparent',
    'listeningActive',
    'audioArmed',
    'cloudSttActive'
  ] as const)('does not recover when %s invalidates the safe handoff', (field) => {
    const invalid = {
      ...eligible,
      [field]: field === 'sameOverlay' ? false : true
    }
    expect(shouldRecoverCompletedOnboardingExit(invalid)).toBe(false)
  })

  it.each([
    'listeningActive',
    'audioArmed',
    'cloudSttActive'
  ] as const)('a capture-only refusal retries instead of dropping (%s)', (field) => {
    expect(completedOnboardingExitFallbackDecision({ ...eligible, [field]: true })).toBe('retry')
  })

  it('keeps recover for the eligible state and drop when a non-capture condition also refuses', () => {
    expect(completedOnboardingExitFallbackDecision(eligible)).toBe('recover')
    expect(completedOnboardingExitFallbackDecision({ ...eligible, listeningActive: true, onboardingLive: true })).toBe(
      'drop'
    )
    expect(completedOnboardingExitFallbackDecision({ ...eligible, audioArmed: true, sameOverlay: false })).toBe('drop')
  })

  it('re-arms one timer after capture blocks the recovery and recovers once capture stops', async () => {
    const exitExclusiveOnboardingStage = vi.fn()
    const overlay = { isDestroyed: () => false }
    const live = { win: overlay, listeningActive: true }
    const fallback = wiredFallback(live, exitExclusiveOnboardingStage)

    fallback.arm(overlay)
    await vi.advanceTimersByTimeAsync(5_000)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(exitExclusiveOnboardingStage).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(1)
    live.listeningActive = false
    await vi.advanceTimersByTimeAsync(5_000)
    expect(exitExclusiveOnboardingStage).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('runs the actual bounded main-process recovery when the renderer never sends onboarding:exit', async () => {
    const exitExclusiveOnboardingStage = vi.fn()
    const overlay = { isDestroyed: () => false }
    const fallback = wiredFallback({ win: overlay, listeningActive: false }, exitExclusiveOnboardingStage)

    fallback.arm(overlay)
    await vi.advanceTimersByTimeAsync(4_999)
    expect(exitExclusiveOnboardingStage).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(exitExclusiveOnboardingStage).toHaveBeenCalledOnce()
  })

  it('cancels the actual fallback when the normal renderer handoff arrives', async () => {
    const exitExclusiveOnboardingStage = vi.fn()
    const overlay = { isDestroyed: () => false }
    const fallback = wiredFallback({ win: overlay, listeningActive: false }, exitExclusiveOnboardingStage)

    fallback.arm(overlay)
    fallback.clear(overlay)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(exitExclusiveOnboardingStage).not.toHaveBeenCalled()
  })

  it('cancels a re-armed fallback when the renderer handoff arrives after a capture refusal', async () => {
    const exitExclusiveOnboardingStage = vi.fn()
    const overlay = { isDestroyed: () => false }
    const live = { win: overlay, listeningActive: true }
    const fallback = wiredFallback(live, exitExclusiveOnboardingStage)

    fallback.arm(overlay)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(vi.getTimerCount()).toBe(1)
    fallback.clear({ isDestroyed: () => false })
    expect(vi.getTimerCount()).toBe(1)
    fallback.clear(overlay)
    expect(vi.getTimerCount()).toBe(0)
    live.listeningActive = false
    await vi.advanceTimersByTimeAsync(5_000)
    expect(exitExclusiveOnboardingStage).not.toHaveBeenCalled()
  })

  it('drops a re-armed fallback once its window is destroyed, even while capture is still active', async () => {
    const exitExclusiveOnboardingStage = vi.fn()
    let destroyed = false
    const overlay = { isDestroyed: () => destroyed }
    const live = { win: overlay, listeningActive: true }
    const fallback = wiredFallback(live, exitExclusiveOnboardingStage)

    fallback.arm(overlay)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(vi.getTimerCount()).toBe(1)
    destroyed = true
    await vi.advanceTimersByTimeAsync(5_000)
    expect(vi.getTimerCount()).toBe(0)
    live.listeningActive = false
    await vi.advanceTimersByTimeAsync(5_000)
    expect(exitExclusiveOnboardingStage).not.toHaveBeenCalled()
  })
})
