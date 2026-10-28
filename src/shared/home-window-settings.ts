import { z } from 'zod'
import { defineSettingsFeature } from './settings-feature-module'

/**
 * The Home window's remembered place per display (G51, R054). Fractions of each display's work area, never a raw
 * desktop coordinate; it stays in the encrypted local settings profile and is never sent to Operator or a meeting.
 * Only main writes it (the Home window reports nothing; main reads the window's own bounds). A malformed value loads
 * as empty, so a corrupted entry can only cost the remembered place, never the profile.
 */
const Fraction = z.number().finite().min(0).max(1)

export const HomeBoundsEntrySchema = z
  .object({ x: Fraction, y: Fraction, width: Fraction, height: Fraction, at: z.number().int().nonnegative() })
  .strict()

export const HomeWindowSettingsShape = {
  homeBoundsByDisplay: z.record(z.string().regex(/^-?\d{1,20}$/), HomeBoundsEntrySchema).catch({})
}

export const HOME_WINDOW_SETTINGS_DEFAULTS = { homeBoundsByDisplay: {} }

export const HOME_WINDOW_FEATURE = defineSettingsFeature({
  id: 'home-window',
  shape: HomeWindowSettingsShape,
  mainOnlyKeys: ['homeBoundsByDisplay']
})
