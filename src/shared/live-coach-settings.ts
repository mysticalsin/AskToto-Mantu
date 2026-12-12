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
    // Opt-in Monid.ai 360 meeting prep (LinkedIn + company firmographics). Off until explicitly enabled.
    monidPrepEnabled: z.boolean().default(false),
    // Opt-in automatic sync of Monid 360 work-context snapshots into Metis Brain Foundation and optional Obsidian vault.
    monidAutoSecondBrain: z.boolean().default(false),
    // Optional Obsidian Second Brain vault path for meeting-prep Markdown exports (00_Inbox/from-metis/meeting-prep/).
    monidVaultSyncFolder: z.string().max(400).default('')
  }
})

export const LIVE_COACH_SETTINGS_DEFAULTS = {
  liveCoach: false,
  liveCoachIntensity: 'standard' as const,
  liveCoachSources: {} as Record<string, boolean>,
  companyIntelSources: {} as Record<string, boolean>,
  companyIntelFeeds: [] as string[],
  companyIntelContact: '',
  monidPrepEnabled: false,
  monidAutoSecondBrain: false,
  monidVaultSyncFolder: ''
}
