/**
 * Cloudflare AI is no longer an answer provider. This keeps profiles and managed policy written while it was
 * loading intact: without it one retired id in `providerFallbackOrder` fails the whole array.
 *
 * Cloud speech still runs through Cloudflare, so the account id and gateway id stay. The Worker URL goes, after
 * handing over the account id that speech used to read out of it.
 */
import { parseCloudflareAccountId } from './cloud-stt/credentials'

const REMOVED = 'cloudflare'

export const withoutRemovedProvider = (ids: readonly unknown[]): unknown[] => ids.filter((id) => id !== REMOVED)

/** A copy of one raw settings layer (user file or managed policy) with the removed provider taken out. */
export function withoutCloudflareAi(raw: Record<string, unknown>): Record<string, unknown> {
  const out = { ...raw }
  if (out.provider === REMOVED) delete out.provider
  if (Array.isArray(out.providerFallbackOrder)) {
    out.providerFallbackOrder = withoutRemovedProvider(out.providerFallbackOrder)
  }
  if (typeof out.cloudflareBaseUrl === 'string') {
    const account = parseCloudflareAccountId(out.cloudflareBaseUrl)
    if (account) out.cloudflareAccountId = account
  }
  delete out.cloudflareBaseUrl
  return out
}
