/**
 * Brain retention policy (enterprise plan S2, defaults D1-D8). One typed object says what the brain may keep.
 *
 * Most fields are single-valued on purpose: special categories (GDPR Art. 9 / 10), personal life, contact PII,
 * confidential meetings and the evidence requirement can never be loosened by a setting or an admin. The only
 * knob is `employment`: interview / recruiting meetings are ingested into a separate recruiting context by
 * default (D4), and an admin may switch that off with 'exclude'. A local setting can never change it.
 */

export type BrainEmploymentMode = 'recruiting' | 'exclude'

export interface BrainRetentionPolicy {
  readonly specialCategories: 'drop'
  readonly personalLife: 'drop'
  readonly contactPii: 'strip'
  readonly confidential: 'exclude'
  readonly employment: BrainEmploymentMode
  readonly requireEvidence: true
  /** Months the recruiting data of an interview is kept (D4c); the retention sweep enforces it. */
  readonly recruitingRetentionMonths: number
  /** Months any brain-derived data is kept after its meeting (D6); the retention sweep enforces it. */
  readonly brainRetentionMonths: number
  /** false: no meeting is ingested at all (an admin pause, or an unverified managed policy). */
  readonly enabled: boolean
  /** false: the opportunity second pass does not run. */
  readonly opportunityPass: boolean
  /** false: coaching output (do-differently moments, call metrics) is not stored or shown. */
  readonly coaching: boolean
}

export const DEFAULT_BRAIN_RETENTION_POLICY: BrainRetentionPolicy = Object.freeze({
  specialCategories: 'drop',
  personalLife: 'drop',
  contactPii: 'strip',
  confidential: 'exclude',
  employment: 'recruiting',
  requireEvidence: true,
  recruitingRetentionMonths: 12,
  brainRetentionMonths: 24,
  enabled: true,
  opportunityPass: true,
  coaching: true
})

/** Longest retention an override may ask for: it can only shorten the default, never extend it. */
function stricterMonths(candidate: unknown, base: number): number {
  return typeof candidate === 'number' && Number.isInteger(candidate) && candidate >= 1 && candidate < base
    ? candidate
    : base
}

/**
 * Resolve the effective policy. `local` is the settings value and `admin` the Operator value (S4 supplies it).
 * Unknown shapes are ignored. Neither source may loosen anything: every fixed field stays at its default, the
 * retention can only get shorter, and only `admin` may move `employment` (to 'exclude' or back to 'recruiting').
 */
export function resolveBrainRetentionPolicy(local?: unknown, admin?: unknown): BrainRetentionPolicy {
  const obj = (v: unknown): Record<string, unknown> =>
    v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
  const l = obj(local)
  const a = obj(admin)
  const employment: BrainEmploymentMode = a.employment === 'exclude' ? 'exclude' : 'recruiting'
  const d = DEFAULT_BRAIN_RETENTION_POLICY
  // A switch can only be turned OFF by either source; neither can turn on what the other (or the default) left off.
  const off = (key: string): boolean => l[key] === false || a[key] === false
  return Object.freeze({
    ...d,
    employment,
    recruitingRetentionMonths: stricterMonths(
      a.recruitingRetentionMonths,
      stricterMonths(l.recruitingRetentionMonths, d.recruitingRetentionMonths)
    ),
    brainRetentionMonths: stricterMonths(
      a.brainRetentionMonths,
      stricterMonths(l.brainRetentionMonths, d.brainRetentionMonths)
    ),
    // `enabled` is an admin decision only: a local setting cannot pause the brain through this object.
    enabled: a.enabled !== false,
    opportunityPass: !off('opportunityPass'),
    coaching: !off('coaching')
  })
}
