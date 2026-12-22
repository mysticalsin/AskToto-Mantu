/**
 * Cloudflare AI is no longer an answer provider. This keeps profiles and managed policy written while it was
 * loading intact: without it one retired id in `providerFallbackOrder` fails the whole array.
 *
 * Cloud speech still runs through Cloudflare, so the account id and gateway id stay. The Worker URL goes, after
 * handing over the account id that speech used to read out of it.
 */
import { parseCloudflareAccountId } from './cloud-stt/credentials'

const REMOVED = 'cloudflare'

export const withoutRemovedProvider = <T extends readonly unknown[] | null>(ids: T): T =>
  (ids && ids.filter((id) => id !== REMOVED)) as unknown as T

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
