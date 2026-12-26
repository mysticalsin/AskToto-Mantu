/**
 * cli-limit-park.ts: records a capped CLI login in the one health record every surface reads, and lifts it when the
 * zero-token session check shows the CLI is usable again. Store-free on purpose. Never spends a model turn.
 */
import type { ProviderId } from '@shared/providers'
import { classifyExhaustion } from './exhaustion'
import { recordExhausted, resetProviderHealth, unhealthyProviders } from './provider-health'

const isParked = (p: ProviderId, now: number): boolean =>
  unhealthyProviders(now).some((u) => u.provider === p && u.reason === 'usage-cap')

/** A session probe that finds the login capped (`weekly-limit`) parks it, honouring a stated reset. Any other
 *  verdict changes nothing. A park already on record is kept unless the text states a new reset, so repeated probes
 *  never push the estimated reset forward. */
export function parkCliLimit(p: ProviderId, session: string, text: string, now = Date.now()): void {
  if (session !== 'weekly-limit') return
  const sig = classifyExhaustion(text, null, now)
  if (isParked(p, now) && sig?.resetAt == null) return
  recordExhausted(
    p,
    'usage-cap',
    { resetAt: sig?.resetAt ?? null, retryAfterMs: sig?.retryAfterMs ?? null, message: 'Usage limit reached.' },
    now
  )
}

const lastIdentity = new Map<ProviderId, string>()
const probeParked = new Set<ProviderId>()

export function resetCliProbeMemory(): void {
  lastIdentity.clear()
  probeParked.clear()
}

/** The login's identity as the status text states it (account or organization fields); '' when it states none. */
function identityOf(text: string): string {
  const found = [...text.matchAll(/"(email|accountUuid|account_uuid|orgId|organizationId|userId)"\s*:\s*"([^"]+)"/g)]
  return found.map((m) => `${m[1]}=${m[2]}`).join('|')
}

/**
 * Every zero-token session probe passes through here. A changed login identity lifts a park at once (new account,
 * new allowance). A `live` verdict lifts a park the probe itself made; a park made by a real failed ask stays,
 * because a login-only probe cannot see a spent window (the person's "Check again" lifts it, see markCliConnected).
 */
export function noteCliProbe(p: ProviderId, session: string, text: string, now = Date.now()): void {
  const id = identityOf(text)
  const previous = lastIdentity.get(p)
  if (id) lastIdentity.set(p, id)
  const changed = !!id && previous !== undefined && previous !== id
  if (isParked(p, now) && (changed || (session === 'live' && probeParked.has(p)))) {
    resetProviderHealth(p)
    probeParked.delete(p)
  }
  if (session === 'weekly-limit') {
    if (!isParked(p, now)) probeParked.add(p)
    parkCliLimit(p, session, text, now)
  }
}
