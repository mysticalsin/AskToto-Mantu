/**
 * Typed local brain retention setting (enterprise plan S4). A person or an IT image may only TIGHTEN the brain:
 * shorter retention, or the opportunity pass / coaching switched off. The effective policy is computed by
 * resolveBrainRetentionPolicy (brain-retention-policy.ts), which ignores any value that would loosen the plan
 * defaults or the signed Operator policy, so this shape is only the validated storage of the person's own choices.
 * It lives in its own module and is composed into the settings schema (voice-settings-composition.ts) so ipc.ts,
 * at its size cap, does not grow.
 */
import { z } from 'zod'
import { defineSettingsFeature } from './settings-feature-module'

// Each field falls back to "not set" when its value is out of range or the wrong type: a damaged or hand-edited
// settings file must never fail to load because of this setting, and an out-of-range value must not loosen anything.
export const BrainRetentionSettingSchema = z
  .object({
    recruitingRetentionMonths: z.number().int().min(1).max(12).optional().catch(undefined),
    brainRetentionMonths: z.number().int().min(1).max(24).optional().catch(undefined),
    opportunityPass: z.literal(false).optional().catch(undefined),
    coaching: z.literal(false).optional().catch(undefined)
  })
  .strip()
  .catch({})
export type BrainRetentionSetting = z.infer<typeof BrainRetentionSettingSchema>

export const BrainRetentionSettingsShape = {
  brainRetention: BrainRetentionSettingSchema.default({})
}

export const BRAIN_RETENTION_SETTINGS_DEFAULTS = { brainRetention: {} as BrainRetentionSetting }

export const BRAIN_RETENTION_FEATURE = defineSettingsFeature({
  id: 'brain-retention',
  shape: BrainRetentionSettingsShape
})
