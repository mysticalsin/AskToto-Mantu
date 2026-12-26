import { z } from 'zod'
import { defineSettingsFeature } from './settings-feature-module'

/**
 * Temporary meeting audio for the careful pass (Settings > Privacy). On by default (owner decision): while Listen runs,
 * each channel's 16 kHz audio is kept in encrypted chunk files on this device, used once after Stop to re-read the
 * transcript with long windows, then deleted (at the latest after 24 hours, swept at launch). It is never uploaded and
 * never part of an export. Off means no audio is written at all and the live transcript is the final one.
 */
export const MEETING_AUDIO_FEATURE = defineSettingsFeature({
  id: 'meeting-audio',
  shape: {
    keepMeetingAudioForCarefulPass: z.boolean().default(true)
  }
})

export const MEETING_AUDIO_SETTINGS_DEFAULTS = {
  keepMeetingAudioForCarefulPass: true
}
