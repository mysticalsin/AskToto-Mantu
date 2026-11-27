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
    liveCoachSources: z.record(z.string().min(1).max(64), z.boolean()).default({}),
    // Company intel sources, by source id. Every one starts off, and none is read while the coach itself is off.
    companyIntelSources: z.record(z.string().min(1).max(64), z.boolean()).default({}),
    // Extra https feeds of publishers the person trusts, read for headlines that name the company.
    companyIntelFeeds: z.array(z.string().url().max(300).startsWith('https://')).max(20).default([]),
    // A contact address the SEC asks of every automated reader. Set by the company; empty keeps the SEC source quiet.
    companyIntelContact: z.string().max(120).default(''),
    // Five minutes before a meeting. External is on until turned off. Internal is off until turned on.
    // External means an attendee domain is not the allowed email domain in Settings → Meetings.
    preMeetingRecapExternal: z.boolean().default(true),
    preMeetingRecapInternal: z.boolean().default(false)
  }
})

export const LIVE_COACH_SETTINGS_DEFAULTS = {
  liveCoach: false,
  liveCoachIntensity: 'standard' as const,
  liveCoachSources: {} as Record<string, boolean>,
  companyIntelSources: {} as Record<string, boolean>,
  companyIntelFeeds: [] as string[],
  companyIntelContact: '',
  preMeetingRecapExternal: true,
  preMeetingRecapInternal: false
}
