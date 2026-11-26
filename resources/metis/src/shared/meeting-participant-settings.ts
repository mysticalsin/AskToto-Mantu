import { z } from 'zod'
import { defineSettingsFeature } from './settings-feature-module'

/**
 * CAP-41 meeting-participant note-taker (desktop side). Off until the user opts in; there is no UI yet, so the only
 * way to turn it on is the settings file or a later ticket's switch. The delivery choice is what the user wants the
 * active bot's notes sent as (never `none`: opting out is the opt-in switch).
 */
export const MEETING_PARTICIPANT_DELIVERIES = ['vault', 'email', 'both'] as const
export const MeetingParticipantDeliverySchema = z.enum(MEETING_PARTICIPANT_DELIVERIES)
export type MeetingParticipantDelivery = z.infer<typeof MeetingParticipantDeliverySchema>

export const MEETING_PARTICIPANT_SETTINGS_DEFAULTS = {
  meetingParticipantOptIn: false,
  meetingParticipantDelivery: 'vault' as MeetingParticipantDelivery
}

export const MEETING_PARTICIPANT_FEATURE = defineSettingsFeature({
  id: 'meeting-participant',
  shape: {
    meetingParticipantOptIn: z.boolean().default(false),
    meetingParticipantDelivery: MeetingParticipantDeliverySchema.default('vault')
  }
})
