export interface CompletedOnboardingExitFallbackState {
  sameOverlay: boolean
  overlayDestroyed: boolean
  onboardingLive: boolean
  overlayTransparent: boolean
  listeningActive: boolean
  audioArmed: boolean
  cloudSttActive: boolean
}

export type CompletedOnboardingExitFallbackDecision = 'recover' | 'retry' | 'drop'

/** The recovery is safe only after the completed opaque setup window loses its renderer handoff. */
export function completedOnboardingExitFallbackDecision(
  state: CompletedOnboardingExitFallbackState
): CompletedOnboardingExitFallbackDecision {
  const handoffLost = state.sameOverlay && !state.overlayDestroyed && !state.onboardingLive && !state.overlayTransparent
  if (!handoffLost) return 'drop'
  // Capture only defers the recovery; the wedged window must still be finished once capture stops.
  return state.listeningActive || state.audioArmed || state.cloudSttActive ? 'retry' : 'recover'
}

export function shouldRecoverCompletedOnboardingExit(state: CompletedOnboardingExitFallbackState): boolean {
  return completedOnboardingExitFallbackDecision(state) === 'recover'
}

/**
 * One fallback slot for a completed onboarding window. `arm` replaces any pending fallback and decides at
 * the wakeup; `clear` cancels only the fallback owned by the given window, or any fallback when called bare.
 */
export function createCompletedOnboardingExitFallback<Overlay, Timer>(deps: {
  schedule: (run: () => void, delayMs: number) => Timer
  cancel: (timer: Timer) => void
  delayMs: number
  readState: (overlay: Overlay) => CompletedOnboardingExitFallbackState
  recover: () => void
}): { arm: (overlay: Overlay) => void; clear: (overlay?: Overlay) => void } {
  let pending: { overlay: Overlay; timer: Timer } | null = null
  const clear = (overlay?: Overlay): void => {
    if (!pending || (overlay && pending.overlay !== overlay)) return
    deps.cancel(pending.timer)
    pending = null
  }
  const arm = (overlay: Overlay): void => {
    clear()
    let armed!: { overlay: Overlay; timer: Timer }
    const timer = deps.schedule(() => {
      if (pending !== armed) return
      pending = null
      const decision = completedOnboardingExitFallbackDecision(deps.readState(overlay))
      // Capture blocked the handoff: re-arm the single slot so recovery runs once capture stops.
      if (decision === 'retry') arm(overlay)
      else if (decision === 'recover') deps.recover()
    }, deps.delayMs)
    armed = { overlay, timer }
    pending = armed
  }
  return { arm, clear }
}
