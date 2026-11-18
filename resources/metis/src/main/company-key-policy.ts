/**
 * Which stored credentials a company install honours. The company app answers through the Operator or a
 * connected CLI, never through a key a person pasted for their own account, so every provider key except
 * Dust (the workspace sign-in token) is refused at the source (store.getApiKey) and by the key handlers.
 */
import type { ProviderId } from '@shared/providers'

export const KEPT_KEY_PROVIDERS: readonly ProviderId[] = ['dust']

/**
 * Refused for LLM use but never deleted by the boot sweep: key-cloudflare.bin also holds the direct speech
 * (cloudflare-nova3) token, which only the speech reader (store.getCloudSttToken) may use, until managed speech
 * is confirmed on every seat.
 */
export const SWEEP_SPARED_PROVIDERS: readonly ProviderId[] = ['cloudflare']

export function personalKeyAllowed(provider: ProviderId): boolean {
  return KEPT_KEY_PROVIDERS.includes(provider)
}

/** What a key handler answers for a credential the company app no longer takes. */
export const PERSONAL_KEY_REFUSAL = {
  ok: false as const,
  error: 'This app answers through your company account; personal API keys are not used.'
}

export function refusePersonalKey(provider: ProviderId): typeof PERSONAL_KEY_REFUSAL | null {
  return personalKeyAllowed(provider) ? null : PERSONAL_KEY_REFUSAL
}
