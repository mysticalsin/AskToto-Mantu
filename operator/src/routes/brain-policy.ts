/**
 * Fleet brain policy routes (enterprise plan S4).
 *
 * Admin console: `GET`/`PUT /v1/admin/brain-policy.json`. Every admin may read; only an `OWNER_EMAILS` address may
 * write, and every write is audited with a before/after snapshot (same contract as the model policy). The PUT body is
 * the whole document body, validated by the shared schema: a retention above its cap or a confidential override is a
 * 400 naming the field, never a silent clamp. `GET /v1/admin/brain-privacy.json` returns the aggregated, content-free
 * retention-filter counts (categories dropped, meetings skipped by reason).
 *
 * Device-facing: `GET /v1/brain-policy`, device-HMAC-authenticated like `/v1/model-policy` (dispatched from index.ts),
 * signed with the secret that request just proved it holds so the desktop verifies it offline. "Not managed" is signed
 * too, so a forged `{policy:null}` can never loosen a verified policy.
 */
import { OPERATOR_LICENSE_HEADER } from '../../../src/shared/operator-hmac'
import { BrainPolicyDocumentSchema } from '../../../src/shared/brain-policy'
import { isAdminEmail, isOwnerEmail } from '../access'
import { auditLog, safeAuditText, type AdminCtx } from './admin-ctx'
import { defineRoute } from './registry'
import { json } from '../http'
import {
  readBrainFilterReport,
  readBrainPolicy,
  signBrainPolicy,
  signUnmanagedBrainPolicy,
  writeBrainPolicy
} from '../brain-policy'

export function registerBrainPolicyRoutes(): void {
  defineRoute<AdminCtx>({
    method: 'GET',
    pattern: '/v1/admin/brain-policy.json',
    auth: 'admin',
    handler: async (_request, ctx) => {
      const policy = await readBrainPolicy(ctx.env.DB)
      return json({ ok: true, policy, isOwner: isOwnerEmail(ctx.email, ctx.env) })
    }
  })
  defineRoute<AdminCtx>({
    method: 'GET',
    pattern: '/v1/admin/brain-privacy.json',
    auth: 'admin',
    handler: async (_request, ctx) => json({ ok: true, report: await readBrainFilterReport(ctx.store, ctx.now) })
  })
  defineRoute<AdminCtx>({
    method: 'PUT',
    pattern: '/v1/admin/brain-policy.json',
    auth: 'admin',
    handler: async (request, ctx) => {
      if (!isAdminEmail(ctx.email, ctx.env)) return json({ ok: false, error: 'Access required' }, 401)
      if (!isOwnerEmail(ctx.email, ctx.env)) {
        await auditLog(ctx, 'brain-policy.denied', null, safeAuditText(`${ctx.email} is not an owner`))
        return json({ ok: false, error: 'Only the owner may change the brain policy.', code: 'not-owner' }, 403)
      }
      const body = (await request.json().catch(() => null)) as unknown
      if (!body || typeof body !== 'object' || Array.isArray(body))
        return json({ ok: false, error: 'invalid json' }, 400)
      const before = await readBrainPolicy(ctx.env.DB)
      const result = await writeBrainPolicy(ctx.env.DB, body, ctx.email, ctx.now)
      if (!result.ok) return json({ ok: false, error: result.error }, result.error === 'db unbound' ? 503 : 400)
      await auditLog(
        ctx,
        'brain-policy.update',
        null,
        safeAuditText(
          `before ${JSON.stringify(before ? stripMeta(before) : null)} after ${JSON.stringify(stripMeta(result.policy))}`,
          500
        )
      )
      return json({ ok: true, policy: result.policy })
    }
  })
}

function stripMeta<T extends { version: number; updatedAt: number; updatedBy: string }>(p: T) {
  const { version: _v, updatedAt: _u, updatedBy: _b, ...rest } = p
  return rest
}

export interface BrainPolicyFetchEnv {
  DB?: import('../d1').D1DatabaseLike
  OPERATOR_INGEST_SECRET: string
}

/** `GET /v1/brain-policy`, device-authenticated. `null` policy = "not managed" (the plan defaults), never an error. */
export async function handleBrainPolicyFetch(
  env: BrainPolicyFetchEnv,
  request: Request,
  now: number
): Promise<Response> {
  const policy = await readBrainPolicy(env.DB)
  const licenseToken = request.headers.get(OPERATOR_LICENSE_HEADER)?.trim()
  const secret = licenseToken || env.OPERATOR_INGEST_SECRET
  if (!secret) return json({ ok: false, error: 'brain policy signing is not configured' }, 503)
  const parsed = policy ? BrainPolicyDocumentSchema.safeParse(policy) : null
  if (!parsed?.success) {
    return json({ ok: true, policy: null, issuedAt: now, signature: await signUnmanagedBrainPolicy(secret, now) })
  }
  return json({ ok: true, policy: parsed.data, signature: await signBrainPolicy(secret, parsed.data) })
}
