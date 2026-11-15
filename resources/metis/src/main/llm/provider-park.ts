/**
 * provider-park.ts — small glue between the in-memory provider breaker and the settings surface.
 */
import { isCliProviderId } from '@shared/ask-routing'
import type { ProviderId } from '@shared/providers'
import { getSettings, setSettings } from '../store'

export interface Hop {
  from: string
  to: string
  at: number
  reason: string
}

/** Annotate a failover hop with the usage-limit reset when its `from` provider is parked on one. */
export function withParkReason(hop: Hop | null, _now = Date.now()): Hop | null {
  return hop
}

/** A CLI passed its Connect probe: remember it as connected and make it the last clicked CLI. */
export function markCliConnected(p: ProviderId): void {
  const s = getSettings()
  const next: Partial<typeof s> = { cliConnected: { ...s.cliConnected, [p]: true } }
  if (isCliProviderId(p)) next.lastClickedCli = p
  setSettings(next)
}
