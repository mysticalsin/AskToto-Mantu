import type { BriefResult } from '@shared/live-coach/brief'

export interface CoachBriefApi {
  /** The card is open. It opens on a click, or when main says the next meeting is ten minutes away. */
  shown: boolean
  /** `null` until main answered. */
  result: BriefResult | null
  loading: boolean
  open(): void
  close(): void
  refresh(): void
}

/** Seam: the brief is never shown yet. */
export function useCoachBrief(): CoachBriefApi {
  return { shown: false, result: null, loading: false, open: () => undefined, close: () => undefined, refresh: () => undefined }
}
