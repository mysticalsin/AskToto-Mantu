import { settingsCopyPlatform } from '@shared/encryption-at-rest-copy'
import { verifyDeviceAsrFit } from '@shared/device-asr-fit'

// Exact text of the soft "not hearing the other side" note, shared by the watchdog (sets it) and the
// first-'them'-emission handler (clears it) so loopback arriving AFTER the watchdog fired isn't left stuck.
// The macOS copy covers both causes (a quiet far side or Screen Recording off) because the watchdog arms at
// channel open and fires even when the permission is granted and nobody has spoken yet (D2-12).
export function themSilentMessage(windows: boolean | 'linux'): string {
  if (windows === true) {
    return 'Not hearing the other side. Check the call volume and that the meeting is playing through your default output device.'
  }
  if (windows === 'linux') {
    return "No audio from the other side yet. If they're speaking, check the call volume and that the meeting is playing through this computer's speakers."
  }
  return "No audio from the other side yet. If they're speaking, check the call volume and that Screen Recording is on."
}
const silentHost = settingsCopyPlatform()
export const THEM_SILENT_MSG = themSilentMessage(silentHost === 'windows' ? true : silentHost === 'linux' ? 'linux' : false)
// Silent-capture-death recovery notes. A Bluetooth headset disconnect, default-device change, or
// lid-close sleep kills a capture track with no error anywhere — the UI kept saying "Listening" while
// a whole side of the meeting was silently lost. Matched by exact string (same contract as the notes above).
export const MIC_LOST_MSG = 'Microphone input stopped (device disconnected or sleep); reconnecting automatically…'
export const THEM_LOST_MSG =
  'System-audio capture stopped (display sleep or a device change); reconnecting automatically…'
// Backpressure became user-visible truncation: transcription fell behind capture long enough that
// audio windows were discarded. Exact-string contract like the other sticky notes.
export const DROPPED_MSG = 'Transcription fell behind, so some audio was skipped. The transcript may have gaps.'

/**
 * The note after finished audio was skipped. Deepgram Nova-3 is named only when the fit check would
 * offer it: the on-device engine is behind and a broker is available.
 */
export function transcriptionBehindNote(brokerAvailable: boolean): string {
  const named = verifyDeviceAsrFit({
    language: 'English',
    probes: [{ engine: 'parakeet', audioSeconds: 6, elapsedMs: 12_000 }],
    brokerAvailable
  }).cloudAlternative
  if (named !== 'deepgram-nova3') return DROPPED_MSG
  return 'Transcription fell behind, so some audio was skipped. Deepgram Nova-3 is the cloud option for the next meeting.'
}
// Exact text of the "offline, waiting to reconnect" / "reconnected, restarting" notes, shared by
// armNetworkRetry (sets them) and the worker's 'ready' handler (clears them once recovery succeeds) —
// matched by exact string so other sticky notes (THEM_SILENT_MSG, the Parakeet-fallback footnote) are
// never accidentally cleared by a network recovery that has nothing to do with them.
export const OFFLINE_MSG =
  "No internet connection. The speech model is paused and will restart automatically once you're back online."
export const RECONNECTING_MSG = 'Back online. Restarting the speech model…'
// A model-load failure that looks connectivity-related (DNS/fetch/ECONNREFUSED-style messages
// transformers.js/fetch surface), so it can be distinguished from a genuine non-network load failure
// (e.g. a missing bundled file) — which should surface as-is instead of wrongly claiming "you're offline".
const NETWORK_ERR =
  /network|fetch failed|enotfound|econnrefused|getaddrinfo|offline|dns|failed to fetch|err_internet_disconnected/i

/** Exported for unit testing — the pure decision behind armNetworkRetry (see useListen below). */
export function looksLikeNetworkError(message: string, online: boolean): boolean {
  return !online || NETWORK_ERR.test(message)
}

/**
 * Exported for unit testing — which live-banner note survives a window that decoded successfully.
 * A Whisper decode failure is per-window, not per-session (the very next window normally transcribes
 * fine), yet its note used to sit in the danger banner for the rest of the meeting because nothing ever
 * retracted it. `decodeNote` is the exact text the failing window put up, so the retraction is an
 * exact-string match — the same contract as OFFLINE_MSG/THEM_SILENT_MSG above, and the reason a fuzzy
 * "clear anything engine-shaped" rule is wrong: it would erase MIC_LOST_MSG/THEM_LOST_MSG/DROPPED_MSG,
 * which describe conditions a decoded window says nothing about.
 */
export function noteAfterDecodedWindow(current: string | null, decodeNote: string | null): string | null {
  return decodeNote !== null && current === decodeNote ? null : current
}

// ---- Q03: honest capture copy (D2-2, D2-3, D2-4, D2-6, D2-7, D2-8, D2-11, D7-4, D7-13) ----
// Exact-string contract like the notes above: the live banner clears or keeps a note by comparing text.

/** Mic recovery used up its retry budget; the only way back is a device change or a restart. */
export const MIC_RECOVERY_FAILED_MSG =
  'Microphone input stopped and could not reconnect. Connect or choose a microphone, and Métis will try again.'

export type CaptureSide = 'you' | 'them'

const sideLabel = (side: CaptureSide): string => (side === 'you' ? 'your microphone' : 'the other side')

/** A cloud transcription track dropped mid-meeting; main is reconnecting it. */
export const cloudTrackReconnectingMessage = (side: CaptureSide): string =>
  `Cloud transcription for ${sideLabel(side)} dropped. Reconnecting…`
/** Main gave up reconnecting the track; the meeting keeps listening on the other side. */
export const cloudTrackLostMessage = (side: CaptureSide): string =>
  `Cloud transcription for ${sideLabel(side)} stopped. Stop and start listening to reconnect.`

/** A language change while a cloud session is live: the socket is not reopened until the next start. */
export const CLOUD_LANGUAGE_NEXT_START_MSG = 'The new speech language applies the next time you start listening.'

/** Windows queued while the speech model was still loading and the queue overflowed (not "fell behind"). */
export const LOADING_DROPPED_MSG = 'The speech model is still loading, so early audio was skipped.'

const device = (windows: boolean): string => (windows ? 'PC' : 'Mac')

/** User copy for a main-initiated forced end of the meeting capture. */
export function revokedCaptureMessage(reason: string | null | undefined, windows: boolean): string {
  switch (reason) {
    case 'screen-locked':
      return `Listening stopped when your ${device(windows)} locked.`
    case 'system-suspend':
      return `Listening stopped when your ${device(windows)} went to sleep.`
    case 'sign-out':
    case 'auth-revoked':
      return 'Listening stopped because your sign-in ended.'
    default:
      return 'Listening stopped.'
  }
}

/** True when a forced end leaves a transcript worth saving (a save needs a signed-in session). */
export function revokeReasonAllowsSave(reason: string | null | undefined): boolean {
  return reason !== 'sign-out' && reason !== 'auth-revoked'
}

/** Appended to the banner only after the revoke-time save has actually resolved. */
export const TRANSCRIPT_SAVED_SUFFIX = ' Your transcript is saved.'

/** Main denied the start-time admission (activation missing or expired). */
export const ADMISSION_DENIED_MSG = "Métis couldn't start listening. Try again."

/** Start only counts when a person clicks a Start control; a start without that click is refused before main. */
export const ADMISSION_NO_GESTURE_MSG = 'Listening starts only from a click on Start listening.'

/** The sentence for a refused start: specific when the missing click is the cause, generic otherwise. */
export function admissionDeniedMessage(denial: 'no-gesture' | null | undefined): string {
  return denial === 'no-gesture' ? ADMISSION_NO_GESTURE_MSG : ADMISSION_DENIED_MSG
}

export type CaptureStartFailureInput = {
  source: 'mic' | 'system' | 'both'
  /** `DOMException.name` from the failed microphone acquisition, when there was one. */
  micErrorName?: string | null
  sysPermDenied: boolean
  windows: boolean
  /** When omitted, `windows` still means Windows and anything else means a Mac. */
  platform?: 'mac' | 'windows' | 'linux'
}

function failureHost(input: Pick<CaptureStartFailureInput, 'windows' | 'platform'>): 'mac' | 'windows' | 'linux' {
  return input.platform ?? (input.windows ? 'windows' : 'mac')
}

function micFailureDetail(name: string | null | undefined, host: 'mac' | 'windows' | 'linux'): string {
  if (name === 'NotReadableError' || name === 'AbortError')
    return "Couldn't start the microphone because another app is using it. Close that app or choose another microphone in Settings → Speech, then try again."
  if (name === 'NotFoundError' || name === 'OverconstrainedError')
    return 'No microphone was found. Connect one or choose another in Settings → Speech, then try again.'
  if (host === 'windows')
    return 'Could not start the microphone. Check that Windows microphone access is allowed for Métis and that a mic is connected.'
  if (host === 'linux')
    return "Couldn't start the microphone. Connect one, or choose another in Settings → Speech, then try again."
  return "Couldn't start the microphone. Check Microphone access in System Settings → Privacy & Security → Microphone."
}

function systemFailureMessage(sysPermDenied: boolean, host: 'mac' | 'windows' | 'linux'): string {
  if (host === 'windows')
    return 'Could not capture system audio. Make sure the meeting plays through your default output device and no other app has it exclusively, or switch Listen to your microphone in Settings → Speech.'
  if (host === 'linux')
    return "Couldn't capture system audio. Check that the meeting plays through this computer's speakers, or switch Listen to your microphone in Settings → Speech."
  return sysPermDenied
    ? 'System audio needs Screen Recording permission. Grant it in System Settings → Privacy & Security → Screen Recording, then restart Listen.'
    : "Couldn't capture system audio. Grant Screen Recording in System Settings, or switch Listen to your microphone in Settings → Speech."
}

/** Banner for a start where nothing came up, classified by cause instead of always blaming permissions. */
export function captureStartFailureMessage(input: CaptureStartFailureInput): string {
  const host = failureHost(input)
  if (input.source === 'system') return systemFailureMessage(input.sysPermDenied, host)
  const mic = micFailureDetail(input.micErrorName, host)
  if (input.source === 'mic') return mic
  const system = host === 'mac' && input.sysPermDenied ? ' System audio also needs Screen Recording permission.' : ''
  return `Couldn't start the microphone or system audio. ${mic}${system}`
}

/** What the lean on-device backup is doing, for copy only. `null` is a package that bundles Parakeet (no backup). */
export type SpeechBackupCopy = { state: string; pct: number | null } | null | undefined

/**
 * Exact text of the live note shown when a meeting runs on the on-device backup because cloud speech could not serve it.
 * Exact-string contract like the notes above, so a later unrelated note is never cleared by mistake.
 */
export const ON_DEVICE_FALLBACK_NOTE = "Using on-device speech: cloud speech isn't available right now."

/** Live note when the selected offline engine is not part of this install and Listen switched to the ready on-device one. */
export const RUNTIME_FALLBACK_NOTE = 'The offline speech engine is not included in this install, so Listen is using on-device speech.'

const backupSuffix = (backup: SpeechBackupCopy): string | null => {
  if (!backup || backup.state === 'not-applicable' || backup.state === 'ready') return null
  if (backup.state === 'waiting' || backup.state === 'downloading' || backup.state === 'verifying') {
    const pct = backup.pct === null ? '' : ` (${Math.max(0, Math.min(99, Math.floor(backup.pct)))}%)`
    return `The on-device backup is still downloading${pct}; try again in a few minutes.`
  }
  return "The on-device backup isn't available."
}

/**
 * Fixed copy for a cloud connect failure; the raw transport text stays in the log. On a lean package the advice to
 * "choose on-device speech" is a dead end until the backup is ready, so it appears only then; otherwise the copy says what
 * the backup is doing. A package that bundles Parakeet (`backup` null) keeps its copy exactly.
 */
export function cloudSpeechStartMessage(code: string | null | undefined, backup?: SpeechBackupCopy): string {
  const suffix = code === 'CLOUD_ONLY' ? null : backupSuffix(backup)
  switch (code) {
    case 'CONNECT':
    case 'EGRESS':
      return suffix
        ? `Couldn't reach cloud speech. ${suffix}`
        : "Couldn't reach the cloud speech service. Check your connection and try again, or choose on-device speech in Settings → Speech."
    case 'CREDENTIALS':
    case 'UNCONFIGURED':
      return suffix
        ? `Cloud speech isn't set up on this device. ${suffix}`
        : "Cloud speech isn't set up on this device. Choose on-device speech in Settings → Speech, or ask your administrator."
    case 'CLOUD_ONLY':
      return "Your organization requires cloud speech, and it isn't available right now. Try again later."
    default:
      return suffix
        ? `Cloud speech couldn't start. ${suffix}`
        : "Cloud speech couldn't start. Try again, or choose on-device speech in Settings → Speech."
  }
}

/** Mac banner when the far side did not come up. The action is "Turn on Meeting audio", not a settings paragraph. */
export const MEETING_AUDIO_OFF_NOTE = 'Meeting audio is off. Listening to your microphone only.'

/** Linux has no Screen Recording grant. The far side missed, so the line points at the speakers. */
export const LINUX_MEETING_AUDIO_OFF_NOTE =
  "No audio from the other side. Check that the meeting plays through this computer's speakers."

/** Both-source capture where the microphone did not come up and system audio did. */
export const MIC_UNAVAILABLE_NOTE = 'Microphone unavailable. Listening to system audio only.'

/**
 * Soft note when a both-source capture brings up exactly one side (null otherwise).
 * A missing far side is one short line on Mac, a speaker check on Linux, and no banner on Windows (OA-11).
 * `sysPermDenied` stays on the signature because listen.ts passes it; the sentence does not use it.
 * A missing microphone keeps its line on every operating system.
 */
export function missingSideNote(
  source: 'mic' | 'system' | 'both',
  micCaptured: boolean,
  sysCaptured: boolean,
  sysPermDenied: boolean,
  windows: boolean | 'linux'
): string | null {
  if (source === 'both' && micCaptured && !sysCaptured) {
    if (windows === 'linux') return LINUX_MEETING_AUDIO_OFF_NOTE
    return windows ? null : MEETING_AUDIO_OFF_NOTE
  }
  if (source === 'both' && !micCaptured && sysCaptured) return MIC_UNAVAILABLE_NOTE
  return null
}

export type MissingSideCapture = {
  /** Copilot error. Null on Windows when only the far side is missing. */
  banner: string | null
  /** Compact-chip cause. Set for either missing side, including Windows with no banner. */
  note: string | null
}

/**
 * One-sided both-source capture: the chip cause and the Copilot banner.
 * Windows keeps the Mic only chip and sends no banner when system audio missed (OA-11).
 * A missing microphone keeps its banner on both operating systems.
 */
export function missingSideCapture(
  source: 'mic' | 'system' | 'both',
  micCaptured: boolean,
  sysCaptured: boolean,
  sysPermDenied: boolean,
  windows: boolean | 'linux'
): MissingSideCapture {
  const banner = missingSideNote(source, micCaptured, sysCaptured, sysPermDenied, windows)
  const systemMissing = source === 'both' && micCaptured && !sysCaptured
  return { banner, note: banner ?? (systemMissing ? MEETING_AUDIO_OFF_NOTE : null) }
}
