import { z } from 'zod'
import { defineSettingsFeature } from './settings-feature-module'

/**
 * Consent for the local agenda and to-do read. Off until the person turns it on.
 * Main does not own the key: the privacy toggle is the person's choice.
 */
export const LocalPimSettingsShape = {
  localPimEnabled: z.boolean().default(false)
}

export const LOCAL_PIM_SETTINGS_DEFAULTS = { localPimEnabled: false }

export const LOCAL_PIM_FEATURE = defineSettingsFeature({
  id: 'local-pim',
  shape: LocalPimSettingsShape
})
