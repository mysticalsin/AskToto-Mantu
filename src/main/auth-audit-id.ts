import { createHash } from 'node:crypto'

const AUDIT_SUBJECT_PREFIX = 'metis-audit-v1\0'

/** Stable non-reversible id for an email or tenant. Empty and non-strings are omitted. */
export function auditSubjectId(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const text = value.trim()
  if (!text) return undefined
  return createHash('sha256').update(`${AUDIT_SUBJECT_PREFIX}${text}`).digest('hex')
}

/** Denial detail: domain stays readable; email and tenant are stable ids, never the raw values. */
export function redactedSignInDenial(
  domain: string,
  email: string,
  tenant: string,
  expectedTenant?: string
): Record<string, string> {
  const detail: Record<string, string> = {}
  if (domain) detail.domain = domain
  const emailId = auditSubjectId(email)
  const tenantId = auditSubjectId(tenant)
  const expectedId = auditSubjectId(expectedTenant)
  if (emailId) detail.attemptedEmailId = emailId
  if (tenantId) detail.attemptedTenantId = tenantId
  if (expectedId) detail.expectedTenantId = expectedId
  return detail
}
