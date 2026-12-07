/**
 * capped-notice.ts: a provider known to be capped (a spent usage window or spent credit, with its reset on
 * record) is skipped until that reset instead of being asked again. A short rate limit or a rejected key is
 * not covered: those stay last-resort candidates, as provider-health.ts promises.
 */
import { formatResetPhrase } from '@shared/reset-time'
import { unhealthyProviders, type UnhealthyProvider } from './provider-health'

export function cappedProvider(provider: string, now = Date.now()): UnhealthyProvider | null {
  const row = unhealthyProviders(now).find((u) => u.provider === provider)
  return row && (row.reason === 'usage-cap' || row.reason === 'quota-exhausted') ? row : null
}

/** One sentence naming what the person can do. Worded to stay clear of exhaustion.ts's keyword banks, so
 *  it can never be classified as a new signal and move the stored reset. */
export function cappedNotice(provider: string, label: string, now = Date.now()): string | null {
  const row = cappedProvider(provider, now)
  if (!row) return null
  return row.reason === 'usage-cap'
    ? `${label} is at its cap (${formatResetPhrase(row.until, now)}): wait until then, or sign in for company AI in Settings → AI.`
    : `${label} is out of credit: add credit, or sign in for company AI in Settings → AI.`
}
