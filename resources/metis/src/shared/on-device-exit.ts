/**
 * The way out for a profile that once chose on-device processing, which no longer exists.
 *
 * The stored profile still holds the choice and every background job refuses it (main/on-device-intent.ts), so
 * Settings offers one switch that writes the retired flags off through the ordinary settings write. Which keys
 * the switch touches is shared so the notice, its managed lock and the tests cannot drift apart.
 */
import type { PublicSettings } from './ipc'

/** The retired settings a managed policy may pin; one pinned key means the person cannot switch here. */
export const ON_DEVICE_RETIRED_KEYS = ['routingMode', 'localLlm', 'brainConsolidation'] as const

export const ON_DEVICE_RETIRED_NOTICE =
  'On-device processing is no longer available. Métis is not indexing your meetings.'

export const ON_DEVICE_MANAGED_COPY = 'Your organisation manages this setting.'

export type OnDeviceKey = (typeof ON_DEVICE_RETIRED_KEYS)[number]

/** True when a managed policy pins any of the retired on-device flags. */
export function onDeviceFlagsManaged(managedKeys: readonly string[]): boolean {
  return ON_DEVICE_RETIRED_KEYS.some((key) => managedKeys.includes(key))
}

/** Every retired on-device flag off. The nested objects are written whole, so the rest of each is carried over. */
export function onDeviceOffPatch(
  s: Pick<PublicSettings, 'localLlm' | 'brainConsolidation'>
): Pick<PublicSettings, 'routingMode' | 'localLlm' | 'brainConsolidation'> {
  return {
    routingMode: 'api',
    localLlm: {
      ...s.localLlm,
      enabled: false,
      useFor: { suggest: false, summary: false, vision: false },
      fallback: false
    },
    brainConsolidation: { ...s.brainConsolidation, preferLocal: false }
  }
}

/** The held keys the person can switch off here. */
export function onDeviceUnlockedKeys(held: readonly OnDeviceKey[], managedKeys: readonly string[]): OnDeviceKey[] {
  return held.filter((key) => !managedKeys.includes(key))
}

/** The off patch for the given keys only. */
export function onDeviceSwitchPatch(
  s: Pick<PublicSettings, 'localLlm' | 'brainConsolidation'>,
  keys: readonly OnDeviceKey[]
): Partial<Pick<PublicSettings, OnDeviceKey>> {
  const off = onDeviceOffPatch(s)
  return Object.fromEntries(keys.map((key) => [key, off[key]]))
}
