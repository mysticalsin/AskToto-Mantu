// Runtime configuration of the Métis VibeApps app, read from environment variables only (VibeApps guide §3a).
// The MCP injects APP_BASE_PATH, APP_SLUG and APP_ENVIRONMENT; KEYVAULT_URI comes with the keyvault dependency.

const DOMAIN_RE = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/

/**
 * Trust modes (docs/design/VIBEAPPS-AUTH.md §4.3):
 *   - `proxy`: a request is believed only when it carries the proxy secret header. Requires the Key Vault secret.
 *   - `unverified`: degraded mode. X-Forwarded-User-* headers are believed as they come; a direct caller could forge
 *     them. Allowed in dev only, and every token says so (`trust: "unverified"`).
 */
export const TRUST_MODES = ['proxy', 'unverified']

export function readConfig(env = process.env) {
  const environment = env.APP_ENVIRONMENT === 'prod' ? 'prod' : env.APP_ENVIRONMENT === 'dev' ? 'dev' : null
  if (!environment) throw new Error('config: APP_ENVIRONMENT must be dev or prod')

  const slug = (env.APP_SLUG || '').trim()
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(slug)) throw new Error('config: APP_SLUG missing or invalid')

  let basePath = (env.APP_BASE_PATH || '/').trim()
  if (!basePath.startsWith('/')) basePath = `/${basePath}`
  if (!basePath.endsWith('/')) basePath = `${basePath}/`

  const domains = (env.METIS_ALLOWED_DOMAINS || '')
    .split(',')
    .map((d) => d.trim().toLowerCase().replace(/^@/, ''))
    .filter(Boolean)
  if (domains.length === 0 || !domains.every((d) => DOMAIN_RE.test(d))) {
    throw new Error('config: METIS_ALLOWED_DOMAINS missing or invalid')
  }

  const trustMode = (env.METIS_TRUST_MODE || 'proxy').trim()
  if (!TRUST_MODES.includes(trustMode)) throw new Error('config: METIS_TRUST_MODE must be proxy or unverified')
  // Degraded mode never reaches production by accident: prod refuses to start with it.
  if (trustMode === 'unverified' && environment !== 'dev') {
    throw new Error('config: METIS_TRUST_MODE=unverified is allowed in dev only')
  }

  const port = Number(env.PORT || 8080)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('config: PORT invalid')

  return {
    environment,
    slug,
    basePath,
    issuer: `metis-identity/${slug}`,
    domains,
    trustMode,
    port,
    keyVaultUri: (env.KEYVAULT_URI || '').trim() || null
  }
}
