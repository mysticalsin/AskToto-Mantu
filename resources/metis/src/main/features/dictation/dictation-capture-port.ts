/**
 * The standalone capture port: how a dictation session (G22) listens without the Métis window.
 *
 * Until now a dictation asked the main window's renderer to open the microphone, so it worked only while that window
 * was visible. A capture host is the other way: main hands it a turn, it opens the microphone in a context of its own
 * (a small dedicated window), keeps the audio in memory for that one turn and reports back what was heard. The host
 * knows nothing about meetings, Listen, the coach or the brain, and the session never gives it any of them.
 *
 * This file is types only. The host is built outside this feature (src/main/features/dictation-capture), so no module
 * of the dictation feature opens a microphone itself.
 */
import type {
  AudioHealthWarning,
  DictationHudPresentation,
  HudActionKind,
  MeetingEdgeDockState,
  MeetingNotchEarsState,
  MemoryWhisperPayload,
  PasteHintPayload
} from '@shared/dictation-hud'
import type { DictationStatus } from '@shared/dictation-status'
import type { DictationCaretRect } from './dictation-ports'

/** Why a capture could not start or broke. Machine reasons only. */
export type DictationCaptureFailure =
  | 'microphone_denied'
  | 'microphone_unavailable'
  | 'device_missing'
  | 'device_lost'
  | 'device_busy'

/** What a sealed capture produced when it has no text to insert. */
export type DictationCaptureEmpty = 'no_speech' | 'recognition_unavailable'

/** The host's way back into the session. Every call names the turn, and the session ignores a stale one. */
export interface DictationCaptureSink {
  /** The microphone is open and audio is flowing. */
  capturing(turnId: string): void
  failed(turnId: string, reason: DictationCaptureFailure): void
  /** The recognized text of the sealed turn. */
  transcript(turnId: string, text: string): void
  /** The sealed turn has nothing to insert. */
  nothing(turnId: string, reason: DictationCaptureEmpty): void
  /** The person (Escape) or the system (the focused app changed) asked to abandon the turn. */
  abandon(why: 'escape' | 'focus'): void
  /** Live 16 kHz mono PCM frame for audio health monitoring and crash-recovery clip buffering. */
  onAudioFrame?(samples: Float32Array): void
  /** Interactive HUD button click (whisper undo or meeting edge dock controls). */
  onHudAction?(action: HudActionKind, id?: string): void
}

export interface DictationCaptureHost {
  /** Bind the session. Called once by the runtime before any turn. */
  attach(sink: DictationCaptureSink): void
  /** Open the microphone for a turn. Fire and forget: the outcome arrives through the sink. */
  begin(turn: { readonly turnId: string; readonly maxMs: number; readonly warm?: boolean }): void
  /**
   * Early arm: the dictation key just went down and may become a hold. Start opening the microphone so the hold's
   * confirmation delay is not added to the microphone's own. Optional: a host without it simply opens at `begin`.
   * Never prompts, never opens without an existing permission, and expires on its own if no turn follows.
   */
  arm?(): void
  /** The press ended without a hold: undo `arm`. Silent if there is nothing armed (a turn took it over). */
  disarm?(): void
  /** The press is still pending: renew the arm's expiry (both here and in the HUD) so it is not dropped before the hold is confirmed or refused. */
  keepArm?(): void
  /** An arm is waiting for its turn (the HUD may open the microphone for it, though no turn exists yet). */
  armed?(): boolean
  /** Hold (true) or give back (false) the Escape key for a turn whose indicator is not drawn. Idempotent. */
  escape?(on: boolean): void
  /** Seal the turn and recognize it, or (cancelled) drop the audio without recognizing anything. */
  end(turn: { readonly turnId: string; readonly cancelled: boolean }): void
  /** A turn holds the host (opening, listening or recognizing). */
  busy(): boolean
  /** The indicator can be shown. False asks the runtime to fall back to a system notification for a failure. */
  canShow(): boolean
  /** The session's status changed: draw it (or hide the indicator on idle). Fixed copy only. */
  show(status: DictationStatus): void
  /**
   * Dictation is on (`enabled`, so the host can get its window ready ahead of the first press), how long to keep the
   * microphone warm between dictations (`warmMs`; 0 keeps it closed whenever the key is up), cue sounds (`cues`),
   * and live HUD presentation / multi-display / menu bar activity configuration.
   */
  configure(options: {
    readonly enabled: boolean
    readonly warmMs: number
    readonly cues?: boolean
    readonly presentation?: DictationHudPresentation
    readonly displayId?: string | null
    readonly menuBarActivityGlyph?: boolean
    readonly meetingEdgeDock?: boolean
  }): void
  /** Update the caret anchor rect for Caret Dot placement. */
  setCaretAnchor?(caretRect: DictationCaretRect | null): void
  /** Show or clear a live audio-health warning badge in the HUD. */
  sendAudioWarning?(warning: AudioHealthWarning | null): void
  /** Show or clear a non-activating paste recovery hint in the HUD. */
  sendPasteHint?(hint: PasteHintPayload | null): void
  /** Show or clear a caret-side correction whisper toast in the HUD. */
  sendWhisper?(whisper: MemoryWhisperPayload | null): void
  /** Show or hide the optional Meeting Screen Edge Dock strip. */
  sendMeetingDock?(dock: MeetingEdgeDockState | null): void
  /** Show or hide the optional Top Notch Meeting Ears strip. */
  sendNotchEars?(notchEars: MeetingNotchEarsState | null): void
  /** Stream live partial words into the Bottom Pill / hover drop menu. */
  sendPreview?(text: string): void
  /** Dismiss the active HUD presence with a particle poof or fade animation. */
  sendDismiss?(style?: 'poof' | 'fade'): void
  /** Show a brief visual-only preview of the configured desktop indicator (never touches the microphone). */
  previewIndicator?(durationMs?: number): void
  dispose(): void
}
