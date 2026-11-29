import type { TotoApi } from './index'

declare global {
  interface Window {
    toto: TotoApi
    /** Set by the preload only when METIS_PERF_IDLE_ORB_OFF=1. Absent means the idle cadence stays on. */
    metisPerf?: { readonly idleOrbOff: true }
  }
}

export {}
