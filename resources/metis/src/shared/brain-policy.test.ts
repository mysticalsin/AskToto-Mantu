import { describe, expect, it } from 'vitest'
import {
  BrainPolicyDocumentSchema,
  DEFAULT_BRAIN_POLICY_BODY,
  SAFEST_BRAIN_POLICY_BODY,
  brainPolicyOverride,
  canonicalBrainPolicyPayload,
  canonicalUnmanagedBrainPolicyPayload,
  parseBrainPolicyBody,
  signBrainPolicyPayload,
  verifyBrainPolicyPayload,
  type BrainPolicyDocument
} from './brain-policy'
import { DEFAULT_BRAIN_RETENTION_POLICY, resolveBrainRetentionPolicy } from './brain-retention-policy'

const doc = (over: Partial<BrainPolicyDocument> = {}): BrainPolicyDocument => ({
  ...DEFAULT_BRAIN_POLICY_BODY,
  version: 5,
  updatedAt: 5,
  updatedBy: 'owner@example.test',
  ...over
})

describe('brain policy document', () => {
  it('has no knob for special categories, personal life or contact details, and confidential is fixed', () => {
    expect(Object.keys(DEFAULT_BRAIN_POLICY_BODY).sort()).toEqual([
      'brainRetentionMonths',
      'coaching',
      'confidential',
      'employment',
      'enabled',
      'opportunityPass',
      'recruitingRetentionMonths'
    ])
    expect(parseBrainPolicyBody({ ...DEFAULT_BRAIN_POLICY_BODY, confidential: 'include' }).ok).toBe(false)
    expect(BrainPolicyDocumentSchema.safeParse(doc({ confidential: 'include' as 'exclude' })).success).toBe(false)
  })

  it('an admin may only shorten retention: recruiting at most 12, brain at most 24, both at least 1', () => {
    const ok = (over: object) => parseBrainPolicyBody({ ...DEFAULT_BRAIN_POLICY_BODY, ...over }).ok
    expect(ok({ recruitingRetentionMonths: 6, brainRetentionMonths: 3 })).toBe(true)
    expect(ok({ recruitingRetentionMonths: 13 })).toBe(false)
    expect(ok({ brainRetentionMonths: 25 })).toBe(false)
    expect(ok({ brainRetentionMonths: 0 })).toBe(false)
    expect(ok({ brainRetentionMonths: 1.5 })).toBe(false)
    expect(ok({ employment: 'include' })).toBe(false)
  })

  it('names the offending field in the error', () => {
    const r = parseBrainPolicyBody({ ...DEFAULT_BRAIN_POLICY_BODY, brainRetentionMonths: 99 })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toContain('brainRetentionMonths')
  })

  it('signs a deterministic canonical payload and rejects any tampered field', async () => {
    const d = doc()
    const sig = await signBrainPolicyPayload('secret-a', canonicalBrainPolicyPayload(d))
    expect(await verifyBrainPolicyPayload('secret-a', canonicalBrainPolicyPayload(d), sig)).toBe(true)
    expect(await verifyBrainPolicyPayload('secret-b', canonicalBrainPolicyPayload(d), sig)).toBe(false)
    for (const tampered of [
      doc({ enabled: false }),
      doc({ employment: 'exclude' }),
      doc({ brainRetentionMonths: 23 }),
      doc({ recruitingRetentionMonths: 11 }),
      doc({ coaching: false }),
      doc({ opportunityPass: false }),
      doc({ version: 6 })
    ]) {
      expect(await verifyBrainPolicyPayload('secret-a', canonicalBrainPolicyPayload(tampered), sig)).toBe(false)
    }
    expect(await verifyBrainPolicyPayload('', canonicalBrainPolicyPayload(d), sig)).toBe(false)
    expect(await verifyBrainPolicyPayload('secret-a', canonicalBrainPolicyPayload(d), '')).toBe(false)
  })

  it('a signed "unmanaged" reply cannot be replayed as a policy and vice versa', async () => {
    const sig = await signBrainPolicyPayload('s', canonicalUnmanagedBrainPolicyPayload(10))
    expect(await verifyBrainPolicyPayload('s', canonicalUnmanagedBrainPolicyPayload(10), sig)).toBe(true)
    expect(await verifyBrainPolicyPayload('s', canonicalUnmanagedBrainPolicyPayload(11), sig)).toBe(false)
    expect(await verifyBrainPolicyPayload('s', canonicalBrainPolicyPayload(doc()), sig)).toBe(false)
  })
})

describe('strictness-only merge into the effective retention policy', () => {
  it('the default admin document changes nothing', () => {
    expect(resolveBrainRetentionPolicy(undefined, brainPolicyOverride(DEFAULT_BRAIN_POLICY_BODY))).toEqual(
      DEFAULT_BRAIN_RETENTION_POLICY
    )
  })

  it('the safest body is stricter than the default on every axis', () => {
    const p = resolveBrainRetentionPolicy(undefined, brainPolicyOverride(SAFEST_BRAIN_POLICY_BODY))
    expect(p).toMatchObject({ enabled: false, employment: 'exclude', opportunityPass: false, coaching: false })
    // fail-closed never shortens retention: that could delete data on an offline first launch
    expect(p.recruitingRetentionMonths).toBe(12)
    expect(p.brainRetentionMonths).toBe(24)
    expect(p.confidential).toBe('exclude')
  })

  it('a local value can switch things off or shorten but never turn on, extend or unpause', () => {
    const admin = brainPolicyOverride({ ...DEFAULT_BRAIN_POLICY_BODY, opportunityPass: false, brainRetentionMonths: 6 })
    const merged = resolveBrainRetentionPolicy(
      { opportunityPass: true, coaching: false, brainRetentionMonths: 20, enabled: true },
      admin
    )
    expect(merged.opportunityPass).toBe(false)
    expect(merged.coaching).toBe(false)
    expect(merged.brainRetentionMonths).toBe(6)
    const paused = resolveBrainRetentionPolicy({ enabled: true }, { enabled: false })
    expect(paused.enabled).toBe(false)
    // a local `enabled: false` is not an admin pause: the setting cannot pause the brain through this object
    expect(resolveBrainRetentionPolicy({ enabled: false }).enabled).toBe(true)
  })

  it('no combination of inputs ever yields a looser policy than the default', () => {
    const inputs: unknown[] = [
      undefined,
      null,
      'x',
      [],
      { brainRetentionMonths: 999, recruitingRetentionMonths: 999, employment: 'recruiting' },
      { brainRetentionMonths: -1, coaching: 'yes', opportunityPass: 1, enabled: 'true' },
      { brainRetentionMonths: 12, recruitingRetentionMonths: 6, coaching: false }
    ]
    for (const l of inputs)
      for (const a of inputs) {
        const p = resolveBrainRetentionPolicy(l, a)
        expect(p.brainRetentionMonths).toBeLessThanOrEqual(24)
        expect(p.recruitingRetentionMonths).toBeLessThanOrEqual(12)
        expect(p.confidential).toBe('exclude')
        expect(p.specialCategories).toBe('drop')
        expect(p.requireEvidence).toBe(true)
      }
  })
})
