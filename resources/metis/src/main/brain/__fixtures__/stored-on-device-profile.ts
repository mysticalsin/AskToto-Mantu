import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * The on-device choices an older profile may still hold in settings.json. setSettings coerces these flags off
 * before it writes, so a test that models such a profile must write the stored file itself.
 */
export const ON_DEVICE_CHOICES = {
  'local summaries': { localLlm: { enabled: true, modelId: 'qwen3.5-0.8b', useFor: { summary: true } } },
  'local routing': { routingMode: 'local' },
  'on-device consolidation': { brainConsolidation: { preferLocal: true } }
} as const

export type OnDeviceChoice = keyof typeof ON_DEVICE_CHOICES

/** Replace settings.json in the profile with the given stored layer, as an older build would have left it. */
export function writeStoredProfile(userData: string, stored: Record<string, unknown>): void {
  writeFileSync(join(userData, 'settings.json'), JSON.stringify(stored), 'utf8')
}
