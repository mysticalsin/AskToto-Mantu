import { assertAllowedM365Scope } from './scopes'

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export interface AdminConsentInput {
  tenant: string
  clientId: string
  scopes: readonly string[]
  redirectUri: string
}

function assertRedirect(raw: string): void {
  let u: URL
  try {
    u = new URL(raw)
  } catch {
    throw new Error('invalid redirect_uri')
  }
  if (u.username || u.password) throw new Error('invalid redirect_uri')
  const loopback = u.protocol === 'http:' && (u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '[::1]')
  if (u.protocol !== 'https:' && !loopback) throw new Error('invalid redirect_uri')
}

/** Builds the Entra v2.0 admin-consent URL for one organisation's single-tenant app. */
export function adminConsentUrl(input: AdminConsentInput): string {
  if (!GUID.test(input.tenant)) throw new Error('tenant must be a GUID')
  if (!GUID.test(input.clientId)) throw new Error('client id must be a GUID')
  if (input.scopes.length === 0) throw new Error('at least one scope is required')
  for (const s of input.scopes) assertAllowedM365Scope(s)
  assertRedirect(input.redirectUri)
  const q = [
    ['client_id', input.clientId],
    ['scope', input.scopes.join(' ')],
    ['redirect_uri', input.redirectUri]
  ]
    .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
    .join('&')
  return `https://login.microsoftonline.com/${input.tenant}/v2.0/adminconsent?${q}`
}
