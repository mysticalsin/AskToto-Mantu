import { afterEach, describe, expect, it } from 'vitest'
import { pickWorkingCliPrimary, workingCliOrder } from '@shared/ask-routing'
import { PROVIDERS, type ProviderId } from '@shared/providers'
import { isCoolingDown, recordExhausted, resetAllProviderHealth } from './llm/provider-health'
import { isCompanyAskRoute, pickCompanyFailover, pickPrimaryProvider } from './ask-route'

interface Seat {
  cliConnected: Record<string, boolean>
  funded: string[]
  /** Providers a person pasted a personal key for (the store may still hand one back in a test). */
  personalKeys?: ProviderId[]
  allowed?: string[] | null
  lastClickedCli?: string | null
}

/**
 * One ask's provider choice, wired from the same pure pieces the ask handler uses: the CLI primary, the park check,
 * the company failover, then the handler's own healthy and last-resort passes over the declaration order.
 */
function firstProvider(seat: Seat, now: number): ProviderId | null {
  const allowed = seat.allowed ?? null
  const eligible = (p: ProviderId, tried: ProviderId[]): boolean =>
    !tried.includes(p) &&
    p !== 'local' &&
    p !== 'dust' &&
    isCompanyAskRoute(p, PROVIDERS[p].kind, seat.funded) &&
    (!allowed || allowed.includes(p)) &&
    (PROVIDERS[p].kind === 'cli'
      ? !!seat.cliConnected[p]
      : (seat.personalKeys ?? []).includes(p) || seat.funded.includes(p))
  const cliPrimary = pickWorkingCliPrimary({
    cliConnected: seat.cliConnected,
    lastClickedCli: seat.lastClickedCli,
    allowed
  })
  const primary = pickPrimaryProvider(undefined, cliPrimary, 'openai')
  if (!isCoolingDown(primary, now)) return primary
  const tried: ProviderId[] = [primary]
  const usable = (p: ProviderId): boolean => !isCoolingDown(p, now)
  const next = pickCompanyFailover({
    cliOrder: workingCliOrder({ cliConnected: seat.cliConnected, lastClickedCli: seat.lastClickedCli, allowed }),
    funded: seat.funded,
    eligible: (p) => eligible(p, tried),
    usable
  })
  if (next) return next
  const order = Object.keys(PROVIDERS) as ProviderId[]
  return order.find((p) => eligible(p, tried) && usable(p)) ?? order.find((p) => eligible(p, tried)) ?? null
}

const NOW = 1_800_000_000_000
const HOUR = 60 * 60 * 1000

afterEach(() => resetAllProviderHealth())

describe('company routing: a connected CLI answers first', () => {
  it('is the primary even when the Operator funds providers', () => {
    const seat: Seat = { cliConnected: { 'claude-cli': true }, funded: ['cloudflare', 'openai'] }
    expect(firstProvider(seat, NOW)).toBe('claude-cli')
  })

  it('prefers the last-clicked CLI when both are connected', () => {
    const seat: Seat = {
      cliConnected: { 'claude-cli': true, 'codex-cli': true },
      funded: ['cloudflare'],
      lastClickedCli: 'codex-cli'
    }
    expect(firstProvider(seat, NOW)).toBe('codex-cli')
  })
})

describe('company routing: a parked CLI hands over to the Operator, never to a personal key', () => {
  it('sends the next ask to the Operator route while the CLI is parked for a usage cap', () => {
    recordExhausted('claude-cli', 'usage-cap', { resetAt: NOW + 3 * HOUR }, NOW)
    const seat: Seat = { cliConnected: { 'claude-cli': true }, funded: ['cloudflare'] }
    expect(isCoolingDown('claude-cli', NOW + HOUR)).toBe(true)
    expect(firstProvider(seat, NOW + HOUR)).toBe('cloudflare')
  })

  it('goes to the other connected CLI before the Operator', () => {
    recordExhausted('claude-cli', 'usage-cap', { resetAt: NOW + 3 * HOUR }, NOW)
    const seat: Seat = {
      cliConnected: { 'claude-cli': true, 'codex-cli': true },
      funded: ['cloudflare'],
      lastClickedCli: 'claude-cli'
    }
    expect(firstProvider(seat, NOW + HOUR)).toBe('codex-cli')
  })

  it('never falls to a personal key when the Operator funds nothing', () => {
    recordExhausted('claude-cli', 'usage-cap', { resetAt: NOW + 3 * HOUR }, NOW)
    const seat: Seat = { cliConnected: { 'claude-cli': true }, funded: [], personalKeys: ['openai', 'anthropic'] }
    expect(firstProvider(seat, NOW + HOUR)).toBeNull()
  })

  it('never falls to a personal key ahead of a parked Operator route', () => {
    recordExhausted('claude-cli', 'usage-cap', { resetAt: NOW + 3 * HOUR }, NOW)
    recordExhausted('cloudflare', 'quota-exhausted', { resetAt: NOW + 3 * HOUR }, NOW)
    const seat: Seat = { cliConnected: { 'claude-cli': true }, funded: ['cloudflare'], personalKeys: ['openai'] }
    expect(firstProvider(seat, NOW + HOUR)).toBe('cloudflare')
  })

  it('never picks a funded provider the organisation policy rejects', () => {
    recordExhausted('claude-cli', 'usage-cap', { resetAt: NOW + 3 * HOUR }, NOW)
    const seat: Seat = {
      cliConnected: { 'claude-cli': true },
      funded: ['openai', 'cloudflare'],
      allowed: ['claude-cli', 'cloudflare']
    }
    expect(firstProvider(seat, NOW + HOUR)).toBe('cloudflare')
  })

  it('refuses a personal key as a candidate and keeps the CLI, Operator and workspace sign-in', () => {
    expect(isCompanyAskRoute('openai', PROVIDERS.openai.kind, [])).toBe(false)
    expect(isCompanyAskRoute('anthropic', PROVIDERS.anthropic.kind, ['openai'])).toBe(false)
    expect(isCompanyAskRoute('openai', PROVIDERS.openai.kind, ['openai'])).toBe(true)
    expect(isCompanyAskRoute('claude-cli', PROVIDERS['claude-cli'].kind, [])).toBe(true)
    expect(isCompanyAskRoute('dust', PROVIDERS.dust.kind, [])).toBe(true)
  })
})

describe('company routing: the CLI is primary again when its park ends', () => {
  it('returns to the CLI on the next ask once the reset time has passed, with no restart', () => {
    recordExhausted('claude-cli', 'usage-cap', { resetAt: NOW + 3 * HOUR }, NOW)
    const seat: Seat = { cliConnected: { 'claude-cli': true }, funded: ['cloudflare'] }
    expect(firstProvider(seat, NOW + 2 * HOUR)).toBe('cloudflare')
    expect(firstProvider(seat, NOW + 3 * HOUR + 1)).toBe('claude-cli')
  })
})
