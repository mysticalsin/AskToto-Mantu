// Secrets of the Métis VibeApps app, read from its Key Vault at runtime through the container's managed identity.
// The app owner writes them with `az keyvault secret set` (VibeApps guide §5); values never live in the image or repo.
//
//   metis-identity-signing-key  Ed25519 private key, PKCS#8 PEM (`openssl genpkey -algorithm ed25519`)
//   metis-tenant-id             Mantu Entra tenant id, written into every token's `tid`
//   metis-proxy-secret          only in trust mode `proxy`: the value the VibeApps proxy adds as X-Metis-Proxy-Secret

import { createPrivateKey, createPublicKey } from 'node:crypto'

export const SECRET_NAMES = {
  signingKey: 'metis-identity-signing-key',
  tenantId: 'metis-tenant-id',
  proxySecret: 'metis-proxy-secret'
}

const GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const KEYVAULT_RESOURCE = 'https://vault.azure.net'
const RETRY_AFTER_MS = 60_000

/** Read one secret through the Container Apps managed-identity endpoint. Returns null when it does not exist. */
export function keyVaultReader({ keyVaultUri, env = process.env, fetchImpl = fetch }) {
  let cached = null
  async function accessToken() {
    if (cached && cached.expiresAt - 60_000 > Date.now()) return cached.token
    const endpoint = env.IDENTITY_ENDPOINT
    const header = env.IDENTITY_HEADER
    if (!endpoint || !header) throw new Error('secrets: no managed identity endpoint')
    const url = new URL(endpoint)
    url.searchParams.set('resource', KEYVAULT_RESOURCE)
    url.searchParams.set('api-version', '2019-08-01')
    if (env.AZURE_CLIENT_ID) url.searchParams.set('client_id', env.AZURE_CLIENT_ID)
    const res = await fetchImpl(url, { headers: { 'X-IDENTITY-HEADER': header } })
    if (!res.ok) throw new Error(`secrets: managed identity answered ${res.status}`)
    const body = await res.json()
    if (typeof body.access_token !== 'string') throw new Error('secrets: managed identity returned no token')
    const expiresOn = Number(body.expires_on) * 1000
    cached = { token: body.access_token, expiresAt: Number.isFinite(expiresOn) ? expiresOn : Date.now() + 300_000 }
    return cached.token
  }
  return async function readSecret(name) {
    if (!keyVaultUri) throw new Error('secrets: KEYVAULT_URI not set')
    const url = new URL(`secrets/${encodeURIComponent(name)}`, keyVaultUri.endsWith('/') ? keyVaultUri : `${keyVaultUri}/`)
    url.searchParams.set('api-version', '7.4')
    const res = await fetchImpl(url, { headers: { Authorization: `Bearer ${await accessToken()}` } })
    if (res.status === 404) return null
    if (!res.ok) throw new Error(`secrets: Key Vault answered ${res.status} for ${name}`)
    const body = await res.json()
    return typeof body.value === 'string' ? body.value : null
  }
}

/** Turn raw secret values into the material the handler needs. Throws on anything malformed. */
export function parseSecrets({ signingKeyPem, tenantId, proxySecret }, trustMode) {
  if (!signingKeyPem) throw new Error(`secrets: ${SECRET_NAMES.signingKey} missing`)
  const privateKey = createPrivateKey(signingKeyPem)
  if (privateKey.asymmetricKeyType !== 'ed25519') throw new Error(`secrets: ${SECRET_NAMES.signingKey} is not Ed25519`)
  const jwk = createPublicKey(privateKey).export({ format: 'jwk' })
  const tid = (tenantId || '').trim().toLowerCase()
  if (!GUID_RE.test(tid)) throw new Error(`secrets: ${SECRET_NAMES.tenantId} missing or not a GUID`)
  let proxy = null
  if (trustMode === 'proxy') {
    proxy = (proxySecret || '').trim()
    if (proxy.length < 32) throw new Error(`secrets: ${SECRET_NAMES.proxySecret} missing or shorter than 32 characters`)
  }
  return { privateKey, publicKeyRaw: jwk.x, tenantId: tid, proxySecret: proxy }
}

/**
 * Loads the secrets once and keeps them for the life of the process. A failure is retried on the next request after
 * RETRY_AFTER_MS, never on a timer (VibeApps forbids timers in the web process).
 */
export function secretsLoader({ readSecret, trustMode, now = Date.now }) {
  let loaded = null
  let failedAt = null
  let inflight = null
  return async function load() {
    if (loaded) return loaded
    if (failedAt !== null && now() - failedAt < RETRY_AFTER_MS) return null
    if (!inflight) {
      inflight = (async () => {
        try {
          const [signingKeyPem, tenantId, proxySecret] = await Promise.all([
            readSecret(SECRET_NAMES.signingKey),
            readSecret(SECRET_NAMES.tenantId),
            trustMode === 'proxy' ? readSecret(SECRET_NAMES.proxySecret) : Promise.resolve(null)
          ])
          loaded = parseSecrets({ signingKeyPem, tenantId, proxySecret }, trustMode)
          failedAt = null
          return loaded
        } catch (err) {
          failedAt = now()
          console.error(`identity: secrets not ready: ${err instanceof Error ? err.message : 'unknown error'}`)
          return null
        } finally {
          inflight = null
        }
      })()
    }
    return inflight
  }
}
