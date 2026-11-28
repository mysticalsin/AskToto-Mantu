import { z } from 'zod'
import { defineSettingsFeature } from './settings-feature-module'

/** Cap on Settings → Audio spoken-language chips. Empty means auto / unrestricted. */
export const ASR_SPOKEN_LANGUAGES_MAX = 12

/** Canonical language names (lang-id / Whisper / Parakeet). Trimmed, 2–40 chars, at most 12. */
export const asrSpokenLanguagesSchema = z
  .array(z.string().trim().min(2).max(40))
  .max(ASR_SPOKEN_LANGUAGES_MAX)
  .default([])

/** One settings.asrCorrections entry. Validated per pair so one bad row cannot wipe the array. */
export const AsrCorrectionPairSchema = z.object({
  from: z.string().min(1).max(80),
  to: z.string().max(80)
})

/**
 * ASR settings extracted from ipc.ts so that file stays inside the FF-04 line cap.
 * Engine choice, language hint, spoken-language filter, fallback timestamps, corrections, entity bias.
 */
export const ASR_QUALITY_SHAPE = {
  // Best is default; Fast is a Settings power option (docs/asr/QUALITY.md).
  asrQuality: z.enum(['best', 'fast']).default('best'),
  // parakeet = conservative schema/legacy fallback. Fresh incomplete profiles with >8 GiB physical RAM
  // prefer Whisper in main/store.ts; <=8 GiB or unknown RAM stays Parakeet. This is only a preference,
  // not a runtime/language availability guarantee. apple = on-device Apple Speech
  // (SFSpeechRecognizer via the mac-helper sidecar), macOS 13+ only — see main/apple-speech.ts.
  // Completed sparse legacy profiles keep Parakeet; every explicit or managed engine remains authoritative.
  // NOTE: this zod default is effectively dead (store.ts layers DEFAULT_SETTINGS first); keep both identical.
  asrEngine: z.enum(['whisper', 'parakeet', 'apple']).default('parakeet')
}

export const ASR_LANGUAGE_SHAPE = {
  // Spoken-language hint: 'auto' (per-window detect) or a language display name from LANGUAGE_OPTIONS.
  // Pins Whisper's decoder and Apple Speech's locale. Parakeet always auto-detects.
  asrLanguage: z.string().max(40).default('auto'),
  // Languages the user actually speaks. Empty = unrestricted auto-detect.
  asrSpokenLanguages: asrSpokenLanguagesSchema,
  // Mid-session Parakeet→Whisper fallback timestamp. Checkable in Settings, never a live banner.
  asrLastFallbackAt: z.number().nullable().default(null),
  // WebGPU→CPU (or other backend) ASR fallback. Optional: absent on older persisted settings.
  asrWebgpuFallbackAt: z.number().nullable().optional(),
  // Import that ran on the floor model because the high tier was not in the package. Optional.
  asrImportTierFallbackAt: z.number().nullable().optional(),
  // Capture that requested system audio and ran on the microphone only. Optional.
  micOnlyFallbackAt: z.number().nullable().optional()
}

export const ASR_CORRECTIONS_SHAPE = {
  // Words the ASR engine consistently mishears, always corrected in the live transcript.
  asrCorrections: z.array(AsrCorrectionPairSchema).max(100).default([]),
  // Exact-match casing bias for people and account names the brain already knows. On by default.
  asrEntityBias: z.boolean().default(true)
}

export const ASR_SETTINGS_SCHEMA_SHAPE = {
  ...ASR_QUALITY_SHAPE,
  ...ASR_LANGUAGE_SHAPE,
  ...ASR_CORRECTIONS_SHAPE
}

export const DEFAULT_ASR_SETTINGS = {
  asrQuality: 'best' as const,
  asrEngine: 'parakeet' as const,
  asrLanguage: 'auto',
  asrSpokenLanguages: [] as string[],
  asrLastFallbackAt: null as number | null,
  asrWebgpuFallbackAt: null as number | null,
  micOnlyFallbackAt: null as number | null,
  asrCorrections: [] as Array<{ from: string; to: string }>,
  asrEntityBias: true
}

export const DEFAULT_ASR_QUALITY = {
  asrQuality: DEFAULT_ASR_SETTINGS.asrQuality,
  asrEngine: DEFAULT_ASR_SETTINGS.asrEngine
}

export const DEFAULT_ASR_LANGUAGE = {
  asrLanguage: DEFAULT_ASR_SETTINGS.asrLanguage,
  asrSpokenLanguages: DEFAULT_ASR_SETTINGS.asrSpokenLanguages,
  asrLastFallbackAt: DEFAULT_ASR_SETTINGS.asrLastFallbackAt,
  asrWebgpuFallbackAt: DEFAULT_ASR_SETTINGS.asrWebgpuFallbackAt,
  micOnlyFallbackAt: DEFAULT_ASR_SETTINGS.micOnlyFallbackAt
}

export const DEFAULT_ASR_CORRECTIONS = {
  asrCorrections: DEFAULT_ASR_SETTINGS.asrCorrections,
  asrEntityBias: DEFAULT_ASR_SETTINGS.asrEntityBias
}

/** Registered so src/shared/asr-settings.ts satisfies the *-settings module convention. */
export const ASR_SETTINGS_FEATURE = defineSettingsFeature({
  id: 'asr',
  shape: ASR_SETTINGS_SCHEMA_SHAPE
})
