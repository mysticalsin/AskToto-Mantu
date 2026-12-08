/**
 * Dictation options (G22), the `voiceActions.dictation` part of the settings. They live inside the `voiceActions` settings object (`voiceActions.dictation`), not in a
 * key of their own: `voiceActions` already has a registered owner, a managed-policy lock and a settings page, and a
 * new top-level key would add lines to the ratcheted `ipc.ts`. Dictation is still independent of voice actions: its
 * own switch, its own chord, its own default.
 *
 * Owner rule (NEEDS_TONY 2026-10-21 19:30): a feature that depends on hardware (a global modifier hold, the
 * microphone) ships ON only after the owner's physical checklist passes. Until then dictation is a Preview feature:
 * ON in QA-identity builds and OFF in release builds. `enabled` is tri-state like voice actions: `null` follows the
 * build default, an explicit boolean is the person's or the organization's choice and wins.
 */
import { z } from 'zod'
import { normalizePasteApps } from './dictation-app-rules'
import { VOICE_CHORD_TOKENS, voiceChordMask, type VoiceChordToken } from './voice/chord-tokens'

/**
 * THE release flag for dictation. ON (owner decision 2026-11-24): dictation ships working. It still needs the OS
 * microphone permission (and Accessibility on a Mac), which Settings explains when missing. QA-identity builds are ON
 * regardless.
 */
export const DICTATION_RELEASE_DEFAULT_ON = true

/** `auto` detects the language per utterance; a language tag pins it (G25). */
export const DICTATION_LANGUAGE_AUTO = 'auto'
export const DICTATION_LANGUAGE_PATTERN = /^(?:auto|[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*)$/

const ChordSchema = z.array(z.enum(VOICE_CHORD_TOKENS)).min(1).max(4)

/**
 * Default dictation chords.
 * macOS: Left Control + Fn (the Clicky default Fn+Control, PROVIDED by the 2.12 spec).
 * Windows: Left Ctrl + Left Alt. PROPOSED and unconfirmed on real hardware: it differs from the voice hold default
 * (Right Ctrl alone), so neither chord's partial press can arm the other, and it is not AltGr (which Windows reports
 * as Left Ctrl + Right Alt), so no layout types a character with it.
 */
export const DICTATION_CHORD_DEFAULTS: { mac: VoiceChordToken[]; win: VoiceChordToken[] } = {
  mac: ['leftControl', 'fn'],
  win: ['leftControl', 'leftAlt']
}

/**
 * How the words reach the field. `auto` (default): typed straight into it; on macOS, when the app refuses a direct write,
 * a paste is the fallback and the clipboard is put back only if nothing else changed it. `type`: never paste, never touch
 * the clipboard; a field that refuses a direct write keeps the words for the person instead. Windows always types
 * (SendInput, no clipboard), so the choice only changes macOS.
 */
export const DICTATION_INSERT_MODES = ['auto', 'type'] as const
export type DictationInsertMode = (typeof DICTATION_INSERT_MODES)[number]

export const DICTATION_HUD_STYLES = [
  'pill',
  'caret',
  'edge',
  'glass',
  'slit',
  'circle',
  'sliver',
  'chamfer',
  'pip',
  'notch'
] as const
export const DictationHudStyleSchema = z.enum(DICTATION_HUD_STYLES)
export type DictationHudStyle = (typeof DICTATION_HUD_STYLES)[number]

export const DICTATION_PILL_LAYOUTS = ['glass', 'compact', 'minimal'] as const
export type DictationPillLayout = (typeof DICTATION_PILL_LAYOUTS)[number]

export const GLASS_ORB_TINTS = ['clear', 'violet', 'blue', 'mint', 'amber', 'pink', 'graphite'] as const
export type GlassOrbTint = (typeof GLASS_ORB_TINTS)[number]

export const GLASS_ORB_SIZES = ['small', 'medium', 'large'] as const
export type GlassOrbSize = (typeof GLASS_ORB_SIZES)[number]

/** Edge placement for the Screen Edge dictation strip (right edge stays reserved for Live Coach). */
export const DICTATION_EDGE_SIDES = ['bottom', 'left'] as const
export type DictationEdgeSide = (typeof DICTATION_EDGE_SIDES)[number]

export const DICTATION_POLISH_LEVELS = ['verbatim', 'clean', 'polished'] as const
export type DictationPolishLevel = (typeof DICTATION_POLISH_LEVELS)[number]

export const SmartLinkSchema = z.object({
  trigger: z.string().trim().min(1).max(60),
  label: z.string().trim().min(1).max(80),
  url: z.string().trim().min(1).max(500)
})
export type SmartLinkRule = z.infer<typeof SmartLinkSchema>

export const VoiceSnippetSchema = z.object({
  trigger: z.string().trim().min(1).max(60),
  expansion: z.string().trim().min(1).max(1000)
})
export type VoiceSnippetRule = z.infer<typeof VoiceSnippetSchema>

export const CustomSpokenRuleSchema = z.object({
  id: z.string().trim().min(1).max(64),
  spoken: z.string().trim().min(1).max(120),
  written: z.string().trim().min(1).max(200),
  enabled: z.boolean().default(true)
})
export type CustomSpokenRule = z.infer<typeof CustomSpokenRuleSchema>

export const PolishLevelsSchema = z.object({
  chat: z.enum(DICTATION_POLISH_LEVELS).default('clean'),
  email: z.enum(DICTATION_POLISH_LEVELS).default('polished'),
  code: z.enum(DICTATION_POLISH_LEVELS).default('verbatim'),
  default: z.enum(DICTATION_POLISH_LEVELS).default('clean')
})
export type DictationPolishLevels = z.infer<typeof PolishLevelsSchema>

export const DEFAULT_POLISH_LEVELS: DictationPolishLevels = {
  chat: 'clean',
  email: 'polished',
  code: 'verbatim',
  default: 'clean'
}

export const DictationSettingsSchema = z.object({
  /** `null` follows the build default (QA on, release per DICTATION_RELEASE_DEFAULT_ON). */
  enabled: z.boolean().nullable().default(null),
  /** Dictation chord per platform. Configurable; the Windows default is PROPOSED. */
  chord: z
    .object({
      mac: ChordSchema.default(DICTATION_CHORD_DEFAULTS.mac),
      win: ChordSchema.default(DICTATION_CHORD_DEFAULTS.win)
    })
    .default(DICTATION_CHORD_DEFAULTS),
  /** Hands-free dictation by a quick double press of the chord (the Clicky gesture). On by default. */
  handsFreeLatch: z.boolean().default(true),
  /**
   * Press once to start and once more to stop, instead of holding the keys. Off by default: the hold is the primary
   * gesture. Each press still has to be held for the chord's usual quarter second to count.
   */
  toggleMode: z.boolean().default(false),
  /**
   * Keep the microphone open for a few seconds after a dictation, so the next one loses no first syllable. Off by
   * default: the microphone is open only while the keys are down (the macOS microphone indicator stays on while warm).
   */
  keepMicWarm: z.boolean().default(false),
  /**
   * Keep dictated text on this device (recovery drafts and learned corrections, the dictation memory). Off by default
   * and never implied by turning dictation on: dictation ships ON, text at rest is the person's own opt-in.
   */
  rememberText: z.boolean().default(false),
  /**
   * A short sound when listening starts and stops and when a dictation could not finish. On by default; the interface
   * sounds master switch silences it too.
   */
  sounds: z.boolean().default(true),
  /** `auto` detects per utterance; a language tag (`en`, `fr`, `zh-TW`, ...) pins it and wins over detection (G25). */
  language: z.string().regex(DICTATION_LANGUAGE_PATTERN).default(DICTATION_LANGUAGE_AUTO),
  /** See DICTATION_INSERT_MODES. */
  insertMode: z.enum(DICTATION_INSERT_MODES).default('auto'),
  /**
   * Apps where the words are pasted instead of typed (slow typing: Office on Windows, terminals). Empty by default; see
   * dictation-app-rules.ts for what an entry is. The insert mode "never paste" overrides it.
   */
  pasteInApps: z.preprocess(normalizePasteApps, z.array(z.string())).default([]),
  /** Active dictation presence style: Bottom Pill, Caret Dot, Screen Edge, Glass Orb, Bezel Slit, or Top Notch. */
  hudStyle: DictationHudStyleSchema.default('pill'),
  /** Layout variant when `hudStyle` is `pill`. */
  hudPillLayout: z.enum(DICTATION_PILL_LAYOUTS).default('glass'),
  /** Optical tint for Glass Orb presence (Bar orb or Dictation HUD). */
  hudGlassTint: z.enum(GLASS_ORB_TINTS).default('violet'),
  /** Diameter preset for Glass Orb dictation HUD. */
  hudGlassSize: z.enum(GLASS_ORB_SIZES).default('medium'),
  /** Resting opacity (0.35-1.0) for Glass Orb presence. */
  hudGlassIdleOpacity: z.number().min(0.35).max(1).default(0.85),
  /** Screen edge side when `hudStyle` is `edge`. */
  hudEdgeSide: z.enum(DICTATION_EDGE_SIDES).default('bottom'),
  /** Optional display id pinning the indicator to a specific monitor (`null` follows active window). */
  hudDisplayId: z.string().nullable().default(null),
  /** Optional compact Screen Edge Dock pill while a meeting is being recorded. */
  meetingEdgeDock: z.boolean().default(false),
  /** Optional menu-bar-height Notch Ears flanking the camera notch during a meeting on macOS. */
  meetingNotchEars: z.boolean().default(false),
  /** Stream live partial words inside the Bottom Pill while holding the dictation key. */
  livePillPreview: z.boolean().default(true),
  /** Automatically format spoken ordinal lists and repair ASR tokenization seams. */
  autoLists: z.boolean().default(true),
  /** Live micro-activity glyph in the macOS menu bar while listening or recording. */
  menuBarActivityGlyph: z.boolean().default(true),
  /** Subtle caret-side confirmation toast when a manual correction is auto-learned. */
  memoryWhisper: z.boolean().default(true),
  /** Non-activating paste recovery hint when direct insertion is blocked by an app or Secure Input. */
  pasteRecoveryHint: z.boolean().default(true),
  /** Automatically pause active media playback on dictation start and resume on stop. */
  mediaAutoPause: z.boolean().default(false),
  /** Surface audio clipping, noisy-room SNR, and clamshell mic fallback warnings in the HUD. */
  audioHealthAlerts: z.boolean().default(true),
  /** Context-aware spacing, mid-sentence lowercase continuation, and terminal period repair. */
  smartSpacing: z.boolean().default(true),
  /** Per-app-category polish level (`verbatim`, `clean`, `polished`). */
  polishLevels: PolishLevelsSchema.default(DEFAULT_POLISH_LEVELS),
  /** Optional sign-off appended for polished email dictations when requested. */
  emailSignOff: z.string().max(120).default(''),
  /** Highlight text in any app and speak a transform command to replace it in place. */
  selectionTransform: z.boolean().default(true),
  /** Spoken trigger phrases that expand into Markdown links. */
  smartLinks: z.array(SmartLinkSchema).max(50).default([]),
  /** Spoken trigger phrases that expand into reusable text snippets. */
  voiceSnippets: z.array(VoiceSnippetSchema).max(50).default([]),
  /** Crash recovery for interrupted dictation clips + 1-click re-transcribe with another model/language. */
  clipRecovery: z.boolean().default(true),
  /** Personal WPM and time-saved insights strip feeding into adoption ROI. */
  voiceInsights: z.boolean().default(true),
  /** Decode live audio prefixes speculatively while holding the key for lower end-to-end latency. */
  fastStreamingPreDecode: z.boolean().default(true),
  /** Automatically seal and transcribe utterances on natural silence pauses without holding a key. */
  continuousHotMic: z.boolean().default(false),
  /** Run an optional fast LLM cleanup pass on polished surfaces, guarded against factual drift. */
  factGuardedPolish: z.boolean().default(false),
  /** User-defined spoken-to-written replacement rules applied safely on word boundaries. */
  customSpokenRules: z.array(CustomSpokenRuleSchema).max(100).default([])
})
export type DictationSettings = z.infer<typeof DictationSettingsSchema>

export const DEFAULT_DICTATION_SETTINGS: DictationSettings = {
  enabled: null,
  chord: { mac: [...DICTATION_CHORD_DEFAULTS.mac], win: [...DICTATION_CHORD_DEFAULTS.win] },
  handsFreeLatch: true,
  toggleMode: false,
  keepMicWarm: false,
  sounds: true,
  rememberText: false,
  language: DICTATION_LANGUAGE_AUTO,
  insertMode: 'auto',
  pasteInApps: [],
  hudStyle: 'pill',
  hudPillLayout: 'glass',
  hudGlassTint: 'violet',
  hudGlassSize: 'medium',
  hudGlassIdleOpacity: 0.85,
  hudEdgeSide: 'bottom',
  hudDisplayId: null,
  meetingEdgeDock: false,
  meetingNotchEars: false,
  livePillPreview: true,
  autoLists: true,
  menuBarActivityGlyph: true,
  memoryWhisper: true,
  pasteRecoveryHint: true,
  mediaAutoPause: false,
  audioHealthAlerts: true,
  smartSpacing: true,
  polishLevels: { ...DEFAULT_POLISH_LEVELS },
  emailSignOff: '',
  selectionTransform: true,
  smartLinks: [],
  voiceSnippets: [],
  clipRecovery: true,
  voiceInsights: true,
  fastStreamingPreDecode: true,
  continuousHotMic: false,
  factGuardedPolish: false,
  customSpokenRules: []
}

/** Whether dictation is on for this build and profile. Pure: the caller names the build. */
export function resolveDictationEnabled(
  stored: Pick<DictationSettings, 'enabled'> | undefined,
  build: { qaIdentity: boolean; releaseDefaultOn?: boolean }
): boolean {
  if (typeof stored?.enabled === 'boolean') return stored.enabled
  return build.qaIdentity || (build.releaseDefaultOn ?? DICTATION_RELEASE_DEFAULT_ON)
}

/**
 * The dictation chord as the watcher's modifier mask for a platform; 0 when the platform has no hold watcher or when
 * the chord equals the voice hold chord. One hold can never mean two things, so a clash switches dictation's chord
 * off (the caller then runs no helper for it) rather than letting two features race for the same activation.
 */
export function resolveDictationChordMask(
  stored: { dictation?: Pick<DictationSettings, 'chord'> } | undefined,
  platform: NodeJS.Platform,
  voiceHoldMask: number
): number {
  const chord = stored?.dictation?.chord ?? DEFAULT_DICTATION_SETTINGS.chord
  const tokens = platform === 'darwin' ? chord.mac : platform === 'win32' ? chord.win : []
  const mask = voiceChordMask(tokens)
  return mask !== 0 && mask === voiceHoldMask ? 0 : mask
}

/** The double-press latch for dictation (hands-free). */
export function resolveDictationLatch(stored: Pick<DictationSettings, 'handsFreeLatch'> | undefined): boolean {
  return stored?.handsFreeLatch ?? DEFAULT_DICTATION_SETTINGS.handsFreeLatch
}

/** Whether a paste may stand in when the field refuses a direct write (macOS). Only `type` forbids it. */
export function resolveDictationAllowPaste(stored: Pick<DictationSettings, 'insertMode'> | undefined): boolean {
  return (stored?.insertMode ?? DEFAULT_DICTATION_SETTINGS.insertMode) !== 'type'
}

/** Press-once-to-start, press-again-to-stop instead of hold-to-talk. */
export function resolveDictationToggle(stored: Pick<DictationSettings, 'toggleMode'> | undefined): boolean {
  return stored?.toggleMode ?? DEFAULT_DICTATION_SETTINGS.toggleMode
}

/** Whether the microphone stays warm between dictations. */
export function resolveDictationKeepWarm(stored: Pick<DictationSettings, 'keepMicWarm'> | undefined): boolean {
  return stored?.keepMicWarm ?? DEFAULT_DICTATION_SETTINGS.keepMicWarm
}

/** Whether the indicator plays its start, stop and error sounds. `uiSounds` is the app-wide interface sounds switch. */
export function resolveDictationSounds(
  stored: Pick<DictationSettings, 'sounds'> | undefined,
  uiSounds: boolean | undefined
): boolean {
  return (stored?.sounds ?? DEFAULT_DICTATION_SETTINGS.sounds) && uiSounds !== false
}

/** Whether dictated text may be kept at rest (the dictation memory). An explicit opt-in only; unset means no. */
export function resolveDictationRememberText(stored: Pick<DictationSettings, 'rememberText'> | undefined): boolean {
  return stored?.rememberText ?? DEFAULT_DICTATION_SETTINGS.rememberText
}
