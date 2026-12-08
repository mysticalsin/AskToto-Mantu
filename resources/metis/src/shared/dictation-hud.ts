/**
 * The standalone dictation HUD: the contract between main and the one small window that both listens (opens the
 * microphone while the dictation key is held) and shows the person that Métis is listening.
 *
 * The HUD has nothing to do with meetings, Listen or the main window. It receives commands from main and answers
 * with events; it never reaches any other channel. Audio travels as bounded 16 kHz mono frames, and main keeps it in
 * memory only for the one turn (it is never written to disk and never reaches a meeting, the coach or the brain).
 *
 * Channel names are literals so the sandboxed HUD preload can use the same strings without a value import (a value
 * import shared with another preload would make the bundler split a chunk, and a sandboxed preload cannot require()
 * secondary chunks). A test pins the preload's copies to these.
 */
import { z } from 'zod'
import type {
  DictationEdgeSide,
  DictationHudStyle,
  DictationPillLayout,
  GlassOrbSize,
  GlassOrbTint
} from './dictation-options'

export const DICTATION_HUD_IPC = {
  /** main -> HUD: one command (open, seal, cancel, view, release, presentation, cue, whisper, pasteHint, dock, warning). */
  command: 'dictation-hud:command',
  /** HUD -> main: one event (ready, opened, frame, sealed, failed, action). */
  event: 'dictation-hud:event'
} as const

/** The recognizer takes 16 kHz mono; the HUD resamples before it sends. */
export const HUD_SAMPLE_RATE = 16_000
/** One frame is at most this many samples (the HUD sends 1024, 64 ms). */
export const HUD_FRAME_MAX_SAMPLES = 4_096
/**
 * Audio kept from before the dictation began, when the microphone was already warm. The key watcher reports a hold only
 * after its quarter second threshold, so this covers speech that started while the keys were still going down.
 */
export const HUD_PRE_ROLL_MS = 450
/**
 * Speech kept from the key going down until the turn opens, when binding the field takes longer than the warm
 * pre-roll. The turn buffer and the HUD frame cap grow by the same amount, so the end of the turn is not cut to
 * make room for the beginning.
 */
export const HUD_ARM_AUDIO_MS = 3_000
/** A warm microphone is released after this long without a dictation (only when the person opted in). */
export const HUD_WARM_MS = 8_000
/**
 * How long an early arm (the microphone opened on key-down, before the hold is confirmed) may wait for its turn. A hold
 * confirms after a quarter second, so this only ever runs out when the turn was refused or its command was lost; the
 * microphone then closes by itself. Both main and the HUD enforce it.
 */
export const HUD_ARM_MS = 2_000
/** How long a turn may listen after the microphone is open. The arm window sits on top of this. */
export const HUD_MAX_TURN_MS = 15_000
/** The HUD's own deadline for the microphone to open, after which main fails the turn. */
export const HUD_OPEN_DEADLINE_MS = 5_000

export const HUD_VIEW_STATES = ['starting', 'listening', 'thinking', 'inserting', 'done', 'failed'] as const
export type HudViewState = (typeof HUD_VIEW_STATES)[number]

export const HUD_CUE_KINDS = ['start', 'stop', 'lock', 'done', 'warning', 'command', 'error'] as const
export type HudCueKind = (typeof HUD_CUE_KINDS)[number]

export const AUDIO_HEALTH_KINDS = ['clipping', 'low-snr', 'clamshell-mic'] as const
export type AudioHealthKind = (typeof AUDIO_HEALTH_KINDS)[number]

export interface AudioHealthWarning {
  readonly kind: AudioHealthKind
  readonly message: string
}

export interface MemoryWhisperPayload {
  readonly heard: string
  readonly written: string
  readonly undoId?: string | null
}

export interface PasteHintPayload {
  readonly shortcut: 'Cmd+V' | 'Ctrl+V'
  readonly reason?: string | null
}

export interface MeetingEdgeDockState {
  readonly active: boolean
  readonly paused: boolean
  readonly elapsedSec: number
  readonly speaker: 'me' | 'them' | 'idle'
  readonly level: number
  readonly bookmarked?: boolean
}

export interface MeetingNotchEarsState {
  readonly active: boolean
  readonly elapsedSec: number
  readonly micLabel?: string
  readonly paused?: boolean
  readonly systemAudio?: boolean
}

export const PILL_QUICK_LANGUAGES = ['auto', 'en', 'fr', 'es', 'de'] as const
export type PillQuickLanguage = (typeof PILL_QUICK_LANGUAGES)[number]

export interface DictationHudPresentation {
  readonly style: DictationHudStyle
  readonly pillLayout: DictationPillLayout
  readonly glassTint: GlassOrbTint
  readonly glassSize: GlassOrbSize
  readonly glassIdleOpacity: number
  readonly edgeSide: DictationEdgeSide
  readonly handsFree?: boolean
  readonly engineLabel?: string | null
  readonly languageLabel?: string | null
  readonly micLabel?: string | null
  readonly livePillPreview?: boolean
  readonly notchEars?: MeetingNotchEarsState | null
}

export const DEFAULT_HUD_PRESENTATION: DictationHudPresentation = {
  style: 'pill',
  pillLayout: 'glass',
  glassTint: 'violet',
  glassSize: 'medium',
  glassIdleOpacity: 0.85,
  edgeSide: 'bottom'
}

/** What the HUD draws. `message` is fixed copy chosen in main from a machine reason; never speech or field text. */
export interface DictationHudView {
  readonly state: HudViewState
  readonly message: string | null
  readonly handsFree?: boolean
  readonly previewText?: string | null
  readonly engineLabel?: string | null
  readonly languageLabel?: string | null
  readonly audioWarning?: AudioHealthWarning | null
}

export type DictationHudCommand =
  /** Start opening the microphone now (the dictation key went down); a later `open` finds it live. No turn yet. */
  | { readonly type: 'arm' }
  /** The key came up before it became a hold: close what `arm` opened (unless the warm hold keeps it). */
  | { readonly type: 'disarm' }
  | { readonly type: 'open'; readonly turnId: string; readonly maxMs: number; readonly warmMs: number }
  | { readonly type: 'seal'; readonly turnId: string }
  | { readonly type: 'cancel'; readonly turnId: string }
  | { readonly type: 'view'; readonly view: DictationHudView }
  /** Close the microphone now, whatever the warm setting says (the feature was turned off, the app is quitting). */
  | { readonly type: 'release' }
  /** Whether the HUD plays its short start, stop and error sounds. Off until told otherwise. */
  | { readonly type: 'cues'; readonly enabled: boolean }
  /** Play a specific procedural earcon immediately when cues are enabled. */
  | { readonly type: 'cue'; readonly cue: HudCueKind }
  /** Update the visual presence mode, layout, tint, size, opacity, and edge placement. */
  | { readonly type: 'presentation'; readonly presentation: DictationHudPresentation }
  /** Show or clear a subtle caret-side memory whisper ("heard -> written" + Undo). */
  | { readonly type: 'whisper'; readonly whisper: MemoryWhisperPayload | null }
  /** Show or clear a non-activating paste recovery hint ("Copied. Press Cmd+V / Ctrl+V"). */
  | { readonly type: 'pasteHint'; readonly hint: PasteHintPayload | null }
  /** Show or hide the optional Meeting Screen Edge Dock strip. */
  | { readonly type: 'meetingDock'; readonly dock: MeetingEdgeDockState | null }
  /** Show or hide the optional Top Notch Meeting Ears strip flanking the camera notch. */
  | { readonly type: 'notchEars'; readonly notchEars: MeetingNotchEarsState | null }
  /** Stream live partial transcription preview text into the Bottom Pill / hover menu. */
  | { readonly type: 'preview'; readonly text: string }
  /** Dismiss the active HUD indicator with a particle poof or quiet fade animation. */
  | { readonly type: 'dismiss'; readonly style?: 'poof' | 'fade' }
  /** Show or clear an audio-health warning badge (clipping, low-SNR, clamshell mic fallback). */
  | { readonly type: 'audioWarning'; readonly warning: AudioHealthWarning | null }
  /** Play a brief visual-only voice wave preview on the desktop HUD (never touches the microphone). */
  | { readonly type: 'previewPulse'; readonly durationMs?: number }

/** Why the HUD could not capture. `denied` is the microphone permission; the others are devices. */
export const HUD_FAILURE_REASONS = ['denied', 'missing', 'busy', 'lost', 'unavailable'] as const
export type HudFailureReason = (typeof HUD_FAILURE_REASONS)[number]

export const HUD_ACTION_KINDS = [
  'undo-whisper',
  'dock-pause',
  'dock-bookmark',
  'dock-stop',
  'set-language',
  'sliver-lock',
  'sliver-stop'
] as const
export type HudActionKind = (typeof HUD_ACTION_KINDS)[number]

const TurnId = z.string().min(1).max(64)

export const DictationHudEventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('ready') }).strict(),
  z.object({ type: z.literal('opened'), turnId: TurnId, warm: z.boolean() }).strict(),
  z
    .object({
      type: z.literal('frame'),
      turnId: TurnId,
      sequence: z.number().int().nonnegative().max(100_000),
      samples: z.instanceof(Float32Array).refine((s) => s.length > 0 && s.length <= HUD_FRAME_MAX_SAMPLES)
    })
    .strict(),
  z.object({ type: z.literal('sealed'), turnId: TurnId, frameCount: z.number().int().nonnegative().max(100_000) }).strict(),
  z.object({ type: z.literal('failed'), turnId: TurnId, reason: z.enum(HUD_FAILURE_REASONS) }).strict(),
  z
    .object({
      type: z.literal('action'),
      action: z.enum(HUD_ACTION_KINDS),
      id: z.string().max(64).optional()
    })
    .strict()
])
export type DictationHudEvent = z.infer<typeof DictationHudEventSchema>

/** The microphone level the meter draws, 0..1, from the RMS of one frame (a gentle curve so quiet speech shows). */
export function hudLevel(samples: ArrayLike<number>): number {
  const count = samples.length
  if (count === 0) return 0
  let sum = 0
  for (let i = 0; i < count; i++) {
    const v = samples[i] as number
    sum += v * v
  }
  const rms = Math.sqrt(sum / count)
  // -50 dBFS maps to 0 and -10 dBFS to 1.
  const db = 20 * Math.log10(Math.max(rms, 1e-5))
  return Math.min(1, Math.max(0, (db + 50) / 40))
}
