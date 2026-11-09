/**
 * The content-free retention-filter event (plan D8) as it travels desktop -> Operator. One closed vocabulary shared by
 * both ends: a filtered meeting reports how many items each CATEGORY removed, a skipped meeting reports its REASON.
 * Nothing else can be expressed, so no transcript, quote, name or meeting reference has a path into the Operator.
 * Wire detail: `f:special=1,personal=0,...` or `s:<reason>`.
 */
import type { RetentionReport } from './brain-retention-filter'

export const BRAIN_FILTER_COUNT_KEYS = [
  'special',
  'personal',
  'protected',
  'contact',
  'evidence',
  'outofscope',
  'kept',
  'dropped'
] as const
export type BrainFilterCountKey = (typeof BRAIN_FILTER_COUNT_KEYS)[number]

export const BRAIN_SKIP_REASONS = [
  'confidential',
  'employment_excluded',
  'personal',
  'unclassified',
  'brain_disabled',
  'retention_expired'
] as const
export type BrainSkipReason = (typeof BRAIN_SKIP_REASONS)[number]

const PERSONAL = new Set(['family', 'personal_life'])
const PROTECTED = new Set(['age', 'nationality', 'marital', 'gender_identity', 'appearance', 'accent'])

export type BrainFilterEvent =
  | { kind: 'filtered'; counts: Record<BrainFilterCountKey, number> }
  | { kind: 'skipped'; reason: BrainSkipReason }

const zero = (): Record<BrainFilterCountKey, number> =>
  Object.fromEntries(BRAIN_FILTER_COUNT_KEYS.map((k) => [k, 0])) as Record<BrainFilterCountKey, number>

/** Reduce a filter report to the closed counts. Every category the lexicon has lands in exactly one bucket. */
export function filterEventFromReport(report: RetentionReport): BrainFilterEvent {
  const counts = zero()
  for (const [category, n] of Object.entries(report.categories)) {
    const key = PERSONAL.has(category) ? 'personal' : PROTECTED.has(category) ? 'protected' : 'special'
    counts[key] += n ?? 0
  }
  counts.contact = Object.values(report.pii).reduce((a, b) => a + b, 0)
  counts.evidence = report.evidenceMissing + report.evidenceUnverifiable
  counts.outofscope = report.outOfScope
  counts.kept = report.itemsKept
  counts.dropped = report.itemsDropped
  return { kind: 'filtered', counts }
}

export function encodeFilterEvent(e: BrainFilterEvent): string {
  if (e.kind === 'skipped') return `s:${e.reason}`
  return `f:${BRAIN_FILTER_COUNT_KEYS.map((k) => `${k}=${Math.max(0, Math.min(99_999, Math.trunc(e.counts[k])))}`).join(',')}`
}

/** Parse a wire detail. Unknown keys, reasons and malformed numbers are ignored or refused, never stored. */
export function parseFilterEventDetail(detail: string | null | undefined): BrainFilterEvent | null {
  if (!detail) return null
  if (detail.startsWith('s:')) {
    const reason = detail.slice(2)
    return (BRAIN_SKIP_REASONS as readonly string[]).includes(reason)
      ? { kind: 'skipped', reason: reason as BrainSkipReason }
      : null
  }
  if (!detail.startsWith('f:')) return null
  const counts = zero()
  for (const part of detail.slice(2).split(',')) {
    const [k, v] = part.split('=')
    const n = Number(v)
    if (
      (BRAIN_FILTER_COUNT_KEYS as readonly string[]).includes(k ?? '') &&
      Number.isInteger(n) &&
      n >= 0 &&
      n < 100_000
    )
      counts[k as BrainFilterCountKey] = n
  }
  return { kind: 'filtered', counts }
}
