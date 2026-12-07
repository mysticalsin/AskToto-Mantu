import type { TotoApi } from './index'

declare global {
  interface Window {
    toto: TotoApi
    /**
     * Set by the preload only when a perf kill switch is exactly `1`.
     * Absent fields keep the idle behaviour. A page cannot set this itself.
     */
    metisPerf?: { readonly idleOrbOff?: true; readonly onboardingCompositorOff?: true }
  }
}

export {}
