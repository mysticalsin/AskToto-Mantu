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
  /** Months the recruiting data of an interview is kept (D4c); S4 enforces it. */
  readonly recruitingRetentionMonths: number
}

export const DEFAULT_BRAIN_RETENTION_POLICY: BrainRetentionPolicy = Object.freeze({
  specialCategories: 'drop',
  personalLife: 'drop',
  contactPii: 'strip',
  confidential: 'exclude',
  employment: 'recruiting',
  requireEvidence: true,
  recruitingRetentionMonths: 12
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
  const base = DEFAULT_BRAIN_RETENTION_POLICY.recruitingRetentionMonths
  return Object.freeze({
    ...DEFAULT_BRAIN_RETENTION_POLICY,
    employment,
    recruitingRetentionMonths: stricterMonths(
      a.recruitingRetentionMonths,
      stricterMonths(l.recruitingRetentionMonths, base)
    )
  })
}
