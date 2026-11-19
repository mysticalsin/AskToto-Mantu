import type { App } from 'electron'
import type { QaBrainFixture } from '@shared/live-coach/qa'
import type { CalendarEventWithSensitivity } from '../calendar'
import type { BriefService } from '../features/live-coach/brief-service'
import type { OwnerSessionAuthority } from './owner-session-authority'

export interface ProductionBriefHost {
  app: Pick<App, 'getPath'>
  ownerSession: Pick<OwnerSessionAuthority, 'currentOwnerKey' | 'currentTenantKey'>
  requireAuth(): boolean
  coachingAllowed(): boolean
  /** The QA harness's stand-in calendar, when it is loaded and seeded. */
  harnessCalendar(): CalendarEventWithSensitivity[] | null
}

/** Seam: the production brief is not wired yet. */
export function createProductionBrief(_host: ProductionBriefHost): { service: BriefService; stop(): void } {
  const unavailable = async (): Promise<{ kind: 'unavailable' }> => ({ kind: 'unavailable' })
  return { service: { get: unavailable, refresh: unavailable }, stop: () => undefined }
}

/** Seam: writes nothing yet. */
export async function seedBrainIntoProfile(_fixture: QaBrainFixture): Promise<boolean> {
  return false
}
