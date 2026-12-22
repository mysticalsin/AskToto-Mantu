/**
 * A profile that never chose a provider answers with the first one that is ready. Worked out on read and never
 * saved, so a choice by the person or by policy always wins.
 */
import { firstReadyProvider } from '@shared/ask-routing'
import type { Settings } from '@shared/ipc'
import type { ProviderId } from '@shared/providers'
import { providerEnvironmentVariable } from './secrets'

export function withFirstReadyProvider(
  value: Settings,
  layers: readonly object[],
  allowed: () => string[] | null,
  hasKeyFile: (id: ProviderId) => boolean
): Settings {
  if (layers.some((layer) => 'provider' in layer)) return value
  // Presence only: decrypting here could prompt the OS keychain, or cache a miss before the app is ready.
  const hasKey = (id: ProviderId): boolean => !!process.env[providerEnvironmentVariable(id)] || hasKeyFile(id)
  const first = firstReadyProvider({ ...value, allowed: allowed(), hasKey })
  return first ? { ...value, provider: first } : value
}
