/**
 * provider-park.ts — small glue between the in-memory provider breaker and the settings surface.
 */
import { isCliProviderId } from '@shared/ask-routing'
import { limitReason } from '@shared/failover-line'
import type { ProviderId } from '@shared/providers'
import { getSettings, setSettings } from '../store'
import { parkCliLimit } from './cli-limit-park'
import { resetProviderHealth, unhealthyProviders } from './provider-health'

export { parkCliLimit }
export { restoreCliLimits } from './cli-limit-store'

export interface Hop {
  from: string
  to: string
  at: number
  reason: string
}

/** Annotate a failover hop with the usage-limit reset when its `from` provider is parked on one. */
export function withParkReason(hop: Hop | null, now = Date.now()): Hop | null {
  if (!hop) return null
  const parked = unhealthyProviders(now).find((u) => u.provider === hop.from && u.reason === 'usage-cap')
  return parked ? { ...hop, reason: limitReason(parked.until) } : hop
}

/** A CLI passed its Connect probe: remember it as connected and make it the last clicked CLI. A live session
 *  drops any usage-limit park; a signed-in but capped one (`weekly-limit`) keeps or records its park. */
export function markCliConnected(p: ProviderId, session?: string, text = ''): void {
  if (session === 'weekly-limit') parkCliLimit(p, session, text)
  else resetProviderHealth(p)
  const s = getSettings()
  const next: Partial<typeof s> = { cliConnected: { ...s.cliConnected, [p]: true } }
  if (isCliProviderId(p)) next.lastClickedCli = p
  setSettings(next)
}
