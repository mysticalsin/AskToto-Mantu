/**
 * Microsoft 365 least-privilege scopes (CAP-30, owner decision (c)).
 * Only narrow per-user read scopes are ever requested. Sites.Read.All,
 * Files.Read.All, any *.All, any ReadWrite and .default are refused.
 *
 * Lives in src/shared so the m365 feature and the custom-MCP admin policy validate scopes against ONE allowlist
 * without importing each other's internals (m365/scopes.ts re-exports this module).
 */

export const M365_BASE_SCOPES = ['openid', 'profile', 'offline_access', 'User.Read'] as const

const SOURCE_SCOPES = {
  mail: 'Mail.Read',
  calendar: 'Calendars.Read',
  files: 'Files.Read' // own OneDrive only
} as const

export type M365Source = keyof typeof SOURCE_SCOPES

const ALLOWED: ReadonlySet<string> = new Set([...M365_BASE_SCOPES, ...Object.values(SOURCE_SCOPES)])

/** Throws unless the scope is exactly one of the allowlisted narrow scopes (case-sensitive). */
export function assertAllowedM365Scope(scope: string): void {
  if (typeof scope !== 'string' || !ALLOWED.has(scope)) {
    throw new Error('m365 scope not permitted')
  }
}

export function m365Scopes(sources: Partial<Record<M365Source, boolean>>): string[] {
  const out: string[] = [...M365_BASE_SCOPES]
  for (const key of Object.keys(sources)) {
    if (!(key in SOURCE_SCOPES)) throw new Error('unknown m365 source')
    if (sources[key as M365Source] === true) out.push(SOURCE_SCOPES[key as M365Source])
  }
  const ordered = [...M365_BASE_SCOPES, ...(['mail', 'calendar', 'files'] as const).map((k) => SOURCE_SCOPES[k])]
  const result = ordered.filter((s) => out.includes(s))
  for (const s of result) assertAllowedM365Scope(s)
  return result
}
