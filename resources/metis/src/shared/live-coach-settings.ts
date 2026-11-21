import { z } from 'zod'
import { COACH_INTENSITIES } from './live-coach/types'
import { defineSettingsFeature } from './settings-feature-module'

/** Live coach: short private cues while recording a call. On by default; the intensity sets how strict the cues are. */
export const LIVE_COACH_FEATURE = defineSettingsFeature({
  id: 'live-coach',
  shape: {
    liveCoach: z.boolean().default(true),
    liveCoachIntensity: z.enum(COACH_INTENSITIES).default('standard')
  }
})

export const LIVE_COACH_SETTINGS_DEFAULTS = { liveCoach: true, liveCoachIntensity: 'standard' as const }
