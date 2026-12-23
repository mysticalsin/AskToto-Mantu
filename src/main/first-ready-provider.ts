/**
 * A profile that never chose a provider answers with the first one that is ready. Worked out on read and never
 * saved, so a choice by the person or by policy always wins.
 */
import { CLI_PROVIDER_IDS, firstReadyProvider } from '@shared/ask-routing'
import type { Settings } from '@shared/ipc'
import type { ProviderId } from '@shared/providers'
import { narrowAllowedForCapability, peekModelPolicy } from './model-policy-client'
import { providerEnvironmentVariable } from './secrets'
import { markNeverChosen, markUnreadable, pickIsStale } from './settings-origin'

/** `layers` is null while the saved settings cannot be read. */
export function withFirstReadyProvider(
  value: Settings,
  layers: readonly object[] | null,
  allowed: () => string[] | null,
  hasKeyFile: (id: ProviderId) => boolean
): Settings {
  if (!layers) {
    markUnreadable(value)
    return value
  }
  if (layers.some((layer) => 'provider' in layer)) return value
  // Presence only: decrypting here could prompt the OS keychain, or cache a miss before the app is ready.
  const hasKey = (id: ProviderId): boolean => !!process.env[providerEnvironmentVariable(id)] || hasKeyFile(id)
  // The same narrowing Ask applies, or the pick is a provider the fleet policy then refuses.
  const approved = narrowAllowedForCapability(value, allowed(), 'askChat', [...CLI_PROVIDER_IDS, 'local'])
  const first = firstReadyProvider({ ...value, allowed: approved, hasKey })
  const picked = first ? { ...value, provider: first } : { ...value }
  markNeverChosen(picked, peekModelPolicy())
  return picked
}

/** The fleet policy changed since this pick was made, so a memoised snapshot has to be worked out again. */
export const isPickStale = (settings: Settings): boolean => pickIsStale(settings, peekModelPolicy())
