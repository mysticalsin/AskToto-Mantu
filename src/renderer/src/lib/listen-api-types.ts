import type { TranscriptLine } from '@shared/ipc'
import type { MeetingPhase } from '@shared/meeting-phase'
import type { Capture } from '@shared/contracts/speech'
import type { CaptureDegraded, CaptureHealth } from './listen-capture-state'
import type { CloudSpeechConsentAcknowledgement } from './cloud-speech-listen'
import type { StopDrainCallback, StopEnd } from './listen-stop-drain'
import type { RecognizerStatus } from './listen-recognizer-status'

export type AudioSource = 'mic' | 'system' | 'both'

export interface BrokerStartInput {
  epoch: number
  captureId: string
  capture: Capture
  consent: CloudSpeechConsentAcknowledgement
}

export interface ListenApi {
  phase: MeetingPhase
  /** True only after main has accepted this session's setListeningState(true). */
  admitted: boolean
  listening: boolean
  /** True after this session's transcription worker died. A live meeting is then a Stop. */
  crashed: boolean
  /** True only once capture is actually confirmed (mic and/or system audio channel open) — see the
   *  `capturing` field on the internal state above for why this must not be conflated with `listening`. */
  capturing: boolean
  paused: boolean
  ready: boolean
  loading: boolean
  lines: TranscriptLine[]
  error: string | null
  loadingPct: number | null // model-loading progress when the worker reports it; otherwise null
  // True once the active worker reports that 'best' quality was requested but did NOT get the WebGPU/
  // large model (no bundled model, no WebGPU adapter, or a WebGPU load failure) — every packaged build
  // hits this, since the large model is deliberately excluded from release resources. Lets a caller show
  // an honest "reduced" state instead of the toggle silently always running whisper-base.
  qualityDegraded: boolean
  /** Non-null while a requested capture side isn't being heard (see CaptureDegraded above). */
  captureDegraded: CaptureDegraded | null
  /** Current-session microphone format/selection facts; never includes a device ID, label, or audio. */
  captureHealth: CaptureHealth | null
  /** Low-priority current-session cue; true only after bounded live mic silence without admitted speech. */
  noSpeechWarning: boolean
  recognizerStatus: RecognizerStatus | null
  /** Set only when main force-ended the meeting capture (lock, sleep, sign-out); null for a normal Stop. */
  endedBy: { reason: string; startedAt: number } | null
  start: (
    source: AudioSource,
    quality?: 'best' | 'fast',
    engine?: 'whisper' | 'parakeet' | 'apple' | 'cohere' | 'tinyasr' | 'cloud',
    language?: string,
    startedAt?: number,
    cloudConsent?: CloudSpeechConsentAcknowledgement
  ) => Promise<void>
  /** Stop observer receives `drained` after ordinary completion, `aborted` after a decoder crash, or
   *  `revoked` when main forcibly ends the owning capture. `text()` is current at callback time but not
   *  guaranteed complete. Skipped if a fresh start() supersedes Stop. */
  stop: (onDrained?: StopDrainCallback, end?: StopEnd | false) => void
  /** A start is still on its way: asked for, and neither running nor refused yet. */
  starting: () => boolean
  /** Stop is waiting for a speech model; `endStopWait` gives that wait up so a new meeting can start. */
  stopWaiting: () => boolean
  endStopWait: () => boolean
  /** Suspend capture without ending the meeting — the transcript, worker, and (on macOS) the fragile
   *  system-audio loopback session all stay warm so resume() picks back up mid-session. */
  pause: () => void
  resume: () => void
  clear: () => void
  text: () => string
  /** The committed lines right now, read from the ref (state lags a render), for a save after the drain. */
  getLines: () => TranscriptLine[]
  /** Apply a changed spoken-language setting to the RUNNING session (no capture restart): Whisper gets
   *  a warm re-init (the worker updates its language-follow seed before the already-loaded early
   *  return), Apple Speech reads settings per window main-side, Parakeet always auto-detects. */
  setLanguage: (language: string) => Promise<void>
  /** Re-attach system audio mid-meeting (meeting audio turned Ready after a mic-only start). */
  recoverSystem: () => Promise<void>
}
