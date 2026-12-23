/**
 * Cloudflare AI is no longer an answer provider. This keeps profiles and managed policy written while it was
 * loading intact: without it one retired id in `providerFallbackOrder` fails the whole array.
 *
 * Cloud speech still runs through Cloudflare, so the account id and gateway id stay. The Worker URL goes, after
 * handing over the account id that speech used to read out of it.
 */
import { parseCloudflareAccountId } from './cloud-stt/credentials'
import type { ManagedPolicyAuthority } from './fresh-lean-speech-defaults'

const REMOVED = 'cloudflare'

export const withoutRemovedProvider = <T extends readonly unknown[] | null>(ids: T): T =>
  (ids && ids.filter((id) => id !== REMOVED)) as unknown as T

/**
 * The organization's provider list. A policy that locks the provider to the removed one asked for that vendor
 * and no other, so it allows none. The machine file wins over the per-user one.
 */
export function allowedProvidersFrom(
  authority: Pick<ManagedPolicyAuthority, 'parseAllowed'>,
  admin: string | null,
  user: string | null,
  locked: () => string[]
): string[] | null {
  const named = [admin, user].map(providerOf).find((provider) => provider !== undefined)
  if (named === REMOVED && locked().includes('provider')) return []
  return withoutRemovedProvider(
    (admin ? authority.parseAllowed(admin, 'admin') : null) ?? (user ? authority.parseAllowed(user, 'user') : null)
  )
}

function providerOf(raw: string | null): unknown {
  try {
    return raw ? (JSON.parse(raw) as { provider?: unknown } | null)?.provider : undefined
  } catch {
    return undefined // the policy authority already marks an unparsable file unreadable
  }
}

/** A copy of one raw settings layer (user file or managed policy) with the removed provider taken out. */
export function withoutCloudflareAi<T extends Record<string, unknown> | null>(raw: T): T {
  if (!raw) return raw
  const out: Record<string, unknown> = { ...raw }
  if (out.provider === REMOVED) delete out.provider
  if (Array.isArray(out.providerFallbackOrder)) {
    out.providerFallbackOrder = withoutRemovedProvider(out.providerFallbackOrder)
  }
  if (typeof out.cloudflareBaseUrl === 'string') {
    const account = parseCloudflareAccountId(out.cloudflareBaseUrl)
    if (account) out.cloudflareAccountId = account
  }
  delete out.cloudflareBaseUrl
  return out as T
}
