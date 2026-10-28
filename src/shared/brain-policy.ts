/**
 * Operator brain policy (enterprise plan S4, defaults D1-D8): the typed document an administrator signs and every
 * Métis app verifies before it applies it. The Worker (WebCrypto HMAC) and Electron main (the same global in Node 22)
 * sign and verify the same canonical string, exactly like the fleet model policy (model-policy.ts).
 *
 * What an admin can decide: whether the brain runs at all, whether interviews are ingested into the recruiting
 * context, how long recruiting data and brain-derived data live (only SHORTER than the defaults), and whether the
 * opportunity second pass and coaching are on. What nobody can decide, so the document carries no knob for it:
 * special-category data (D1), personal-life content (D2) and contact details are always dropped, and confidential
 * meetings are never ingested (`confidential` is the literal 'exclude', and any other value is rejected).
 */
import { z } from 'zod'

/** The most months any brain data may live. An admin value may only be lower. */
export const BRAIN_MAX_RETENTION_MONTHS = 24
/** Default recruiting retention (D4c). An admin value may only be lower. */
export const RECRUITING_DEFAULT_RETENTION_MONTHS = 12

const months = (max: number) => z.number().int().min(1).max(max)

export const BrainPolicyBodySchema = z.object({
  enabled: z.boolean(),
  employment: z.enum(['recruiting', 'exclude']),
  recruitingRetentionMonths: months(RECRUITING_DEFAULT_RETENTION_MONTHS),
  brainRetentionMonths: months(BRAIN_MAX_RETENTION_MONTHS),
  opportunityPass: z.boolean(),
  coaching: z.boolean(),
  /** Fixed. A document that says anything else does not parse. */
  confidential: z.literal('exclude')
})
export type BrainPolicyBody = z.infer<typeof BrainPolicyBodySchema>

export const BrainPolicyDocumentSchema = BrainPolicyBodySchema.extend({
  version: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
  updatedBy: z.string().min(1).max(200)
})
export type BrainPolicyDocument = z.infer<typeof BrainPolicyDocumentSchema>

export const SignedBrainPolicySchema = z.object({
  policy: BrainPolicyDocumentSchema,
  signature: z.string().trim().min(16).max(128)
})

export const SignedUnmanagedBrainPolicySchema = z.object({
  issuedAt: z.number().int().nonnegative(),
  signature: z.string().trim().min(16).max(128)
})

/** What an organisation that never set a policy gets: the plan defaults. */
export const DEFAULT_BRAIN_POLICY_BODY: BrainPolicyBody = Object.freeze({
  enabled: true,
  employment: 'recruiting',
  recruitingRetentionMonths: RECRUITING_DEFAULT_RETENTION_MONTHS,
  brainRetentionMonths: BRAIN_MAX_RETENTION_MONTHS,
  opportunityPass: true,
  coaching: true,
  confidential: 'exclude'
})

/**
 * Applied while a managed device cannot show a verified policy (first launch offline, a forged or tampered reply, a
 * rotated credential). The safest reading: new meetings are not ingested, no recruiting data, no second pass, no
 * coaching. Nothing stored is deleted or shortened by it; only a VERIFIED policy decides that.
 */
export const SAFEST_BRAIN_POLICY_BODY: BrainPolicyBody = Object.freeze({
  enabled: false,
  employment: 'exclude',
  // Not shortened: an unverified policy must never trigger a deletion, so the sweep keeps the plan's own limits.
  recruitingRetentionMonths: RECRUITING_DEFAULT_RETENTION_MONTHS,
  brainRetentionMonths: BRAIN_MAX_RETENTION_MONTHS,
  opportunityPass: false,
  coaching: false,
  confidential: 'exclude'
})

/** Validate an admin's submitted body. Returns the first problem as text; never coerces a loosening value. */
export function parseBrainPolicyBody(raw: unknown): { ok: true; body: BrainPolicyBody } | { ok: false; error: string } {
  const parsed = BrainPolicyBodySchema.safeParse(raw)
  if (parsed.success) return { ok: true, body: parsed.data }
  const issue = parsed.error.issues[0]
  const path = issue?.path.join('.') || 'policy'
  return { ok: false, error: `${path}: ${issue?.message ?? 'invalid brain policy'}` }
}

export function canonicalBrainPolicyPayload(p: BrainPolicyDocument): string {
  const flag = (v: boolean): string => (v ? '1' : '0')
  return [
    'metis-brain-policy.v1',
    p.version,
    p.updatedAt,
    p.updatedBy,
    `enabled=${flag(p.enabled)}`,
    `employment=${p.employment}`,
    `recruiting=${p.recruitingRetentionMonths}`,
    `retention=${p.brainRetentionMonths}`,
    `opportunity=${flag(p.opportunityPass)}`,
    `coaching=${flag(p.coaching)}`,
    `confidential=${p.confidential}`
  ].join('.')
}

/** Signed "no brain policy set": like the model policy's, so a forged `{policy:null}` cannot loosen anything. */
export function canonicalUnmanagedBrainPolicyPayload(issuedAt: number): string {
  return `metis-brain-policy.v1.unmanaged.${issuedAt}`
}

/** HMAC-SHA256 of `payload`, lowercase hex, through the WebCrypto global so Worker, main and tests share one path. */
export async function signBrainPolicyPayload(secret: string, payload: string): Promise<string> {
  const enc = new TextEncoder()
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign'
  ])
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(payload)))
  return [...sig].map((b) => b.toString(16).padStart(2, '0')).join('')
}

/** Constant-time check of a payload's signature. An empty secret or signature never verifies. */
export async function verifyBrainPolicyPayload(secret: string, payload: string, signature: string): Promise<boolean> {
  if (!secret || !signature) return false
  const expected = await signBrainPolicyPayload(secret, payload)
  const actual = signature.toLowerCase().trim()
  if (expected.length !== actual.length) return false
  let diff = 0
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ actual.charCodeAt(i)
  return diff === 0
}

/** The override object that `setAdminBrainRetentionPolicy` and `resolveBrainRetentionPolicy` consume. */
export function brainPolicyOverride(p: BrainPolicyBody): Record<string, unknown> {
  return {
    enabled: p.enabled,
    employment: p.employment,
    recruitingRetentionMonths: p.recruitingRetentionMonths,
    brainRetentionMonths: p.brainRetentionMonths,
    opportunityPass: p.opportunityPass,
    coaching: p.coaching
  }
}
