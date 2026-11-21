import { z } from 'zod'
import { defineSettingsFeature } from './settings-feature-module'

/** Version of the consent text the user agrees to before Métis learns their voice. Stored with the grant. */
export const OWNER_VOICE_CONSENT_VERSION = '2026-11-19.1'

/**
 * Speaker Intelligence (docs/SPEAKER-INTELLIGENCE-PLAN.md): "who's speaking" labels on THEM transcript lines
 * from on-device voice embeddings (sherpa-onnx, same addon as Parakeet).
 * `enabled` (default on) gives session-local labels: "Speaker N" clusters held in memory for one meeting. The
 * embedding model ships in every build and speaker-id.ts degrades to unlabeled lines when the extractor is
 * unavailable, so this default costs nothing where it cannot work.
 * `ownerVoice` is the only way a voiceprint is learned: with consent granted, one print of the owner is kept.
 * `voiceMemory` (default off) makes voices kept from earlier versions usable again; it never enrols anyone.
 * `saveVoiceprints` is only parsed, so a stored value from an earlier version stays valid; nothing reads it.
 */
export const SpeakerIdSettingsSchema = z
  .object({
    enabled: z.boolean().default(true),
    saveVoiceprints: z.boolean().default(false),
    voiceMemory: z.boolean().default(false),
    ownerVoice: z
      .object({
        consent: z.enum(['none', 'granted', 'revoked']).default('none'),
        at: z.number().nullable().default(null),
        textVersion: z.string().nullable().default(null)
      })
      .default({ consent: 'none', at: null, textVersion: null })
  })
  .default({
    enabled: true,
    saveVoiceprints: false,
    voiceMemory: false,
    ownerVoice: { consent: 'none', at: null, textVersion: null }
  })
export type SpeakerIdSettings = z.infer<typeof SpeakerIdSettingsSchema>

/** Registered so a `*-settings.ts` module cannot skip the settings registry. `speakerId` stays on BaseSettingsSchema. */
export const SPEAKER_ID_FEATURE = defineSettingsFeature({
  id: 'speaker-id',
  shape: { speakerId: SpeakerIdSettingsSchema }
})

export const DEFAULT_SPEAKER_ID_SETTINGS: SpeakerIdSettings = SpeakerIdSettingsSchema.parse(undefined)

/**
 * Consent and Voice memory as the app reads them. A managed policy (a locked `speakerId`) may hold either one off but
 * can never grant consent or turn Voice memory on, so while managed both read as off, whatever value it carries.
 */
export function effectiveSpeakerPolicy(
  settings: SpeakerIdSettings,
  managed: boolean
): { ownerVoiceConsented: boolean; voiceMemory: boolean } {
  return {
    ownerVoiceConsented: !managed && settings.ownerVoice.consent === 'granted',
    voiceMemory: !managed && settings.voiceMemory
  }
}
