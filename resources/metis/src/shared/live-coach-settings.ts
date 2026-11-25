import { z } from 'zod'
import { COACH_INTENSITIES } from './live-coach/types'
import { defineSettingsFeature } from './settings-feature-module'

/**
 * Live coach: short private cues while recording a call. Off until the person turns it on in Settings, and every
 * call still asks for consent after that. The intensity sets how strict the cues are.
 */
export const LIVE_COACH_FEATURE = defineSettingsFeature({
  id: 'live-coach',
  shape: {
    liveCoach: z.boolean().default(false),
    liveCoachIntensity: z.enum(COACH_INTENSITIES).default('standard'),
    // Which connections the coach may use, by connection id. A missing id is off: every connection starts off.
    liveCoachSources: z.record(z.string().min(1).max(64), z.boolean()).default({})
  }
})

export const LIVE_COACH_SETTINGS_DEFAULTS = {
  liveCoach: false,
  liveCoachIntensity: 'standard' as const,
  liveCoachSources: {} as Record<string, boolean>
}
