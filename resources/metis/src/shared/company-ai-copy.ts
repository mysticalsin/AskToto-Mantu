// The two sentences the seat shows when the company AI route cannot answer, and the mapping from an
// Operator reply to them. Pure: no imports from main, so a Settings banner can reuse the same copy.

export const COMPANY_AI_OFFLINE = ''

export function companyAiAllowanceUsed(_resetAt: number | null): string {
  return ''
}

export function operatorAskFailureCopy(_f: { status: number | null; body?: unknown; thrown?: boolean }): string | null {
  return null
}
