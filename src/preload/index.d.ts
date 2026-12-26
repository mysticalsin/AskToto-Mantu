import type { TotoApi } from './index'

declare global {
  interface Window {
    toto: TotoApi
    /**
     * Set by the preload only when a perf kill switch is exactly `1`.
     * Absent fields keep the idle behaviour. A page cannot set this itself.
     */
    metisPerf?: {
      readonly idleOrbOff?: true
      readonly onboardingCompositorOff?: true
      /** Main's device tier for this launch, only on windows main passes `--metis-device-tier` to. */
      readonly deviceTier?: 'ultra-low-end' | 'low-end' | 'mid-range' | 'high-end'
    }
  }
}

export {}
