/**
 * Cross-platform permission/status helpers for Métis.
 *
 * macOS needs Screen Recording + Mic permissions.
 * Windows needs Mic permission (system audio is captured via loopback without a special permission),
 * and screen recording is per-capture via desktopCapturer (user must approve each app in Settings → Privacy).
 */

import { desktopCapturer, systemPreferences } from 'electron'
import type { PermissionStatus, PlatformPermissions } from '@shared/ipc'

export type { PermissionStatus, PlatformPermissions }

/** Which OS prompts one permissions:requestUpfront call may raise (Apple HIG: request only what the feature
 *  needs, at the moment of need). An onboarding row's Continue names its own permission, so it raises only that
 *  prompt; no argument, or anything else, raises nothing (D1-12: a call can never raise both prompts at once). */
export function permissionAskTargets(kind?: unknown): { microphone: boolean; screenRecording: boolean } {
  return { microphone: kind === 'microphone', screenRecording: kind === 'screenRecording' }
}

/** M2-0429: the Screen Recording diagnosis and this build's identity, supplied by main once it has built
 *  them (capture-permissions/screen-permission.ts). Registered rather than imported so every existing
 *  getPlatformPermissions() caller reports the diagnosis with no change of its own. */
type ScreenDiagnosisProvider = () => Pick<PlatformPermissions, 'screenDiagnosis' | 'identity' | 'appBundlePath'>
let screenDiagnosisProvider: ScreenDiagnosisProvider | null = null

export function setScreenDiagnosisProvider(provider: ScreenDiagnosisProvider | null): void {
  screenDiagnosisProvider = provider
}

/**
 * Evidence from an ACTUAL capture attempt, rather than an OS flag.
 *
 * Windows has no queryable screen-recording permission: `systemPreferences.getMediaAccessStatus` has no
 * 'screen' accessType there, so status was hardcoded 'unknown' forever and the readiness UI could never
 * tell a Windows user whether screenshots would work until one failed mid-meeting. A 1px desktopCapturer
 * probe answers the only question that matters — can this app actually capture right now — and unlike on
 * macOS it raises no prompt, so it is safe to run unattended at startup.
 *
 * Null means "never probed"; callers fall back to 'unknown' rather than guessing 'granted'.
 */
let screenProbeResult: PermissionStatus | null = null

/** Test seam, and the reset point if the OS-level grant could have changed underneath us. */
export function clearScreenProbe(): void {
  screenProbeResult = null
}

/**
 * MQA-110: fold the outcome of a REAL capture back into the readiness cache. The boot probe is a
 * point-in-time snapshot; a user who revokes the Windows graphics-capture permission mid-session would
 * otherwise leave the checklist reporting a stale 'granted' for the life of the process — the very
 * MQA-002 bug, re-created for the revoke-after-grant case. Every actual capture is itself a probe, so
 * recording its result here keeps the status honest at zero extra cost (no second getSources call).
 * win32 only: macOS reads TCC live and never needs this.
 */
export function noteScreenCaptureOutcome(succeeded: boolean): void {
  if (process.platform !== 'win32') return
  screenProbeResult = succeeded ? 'granted' : 'denied'
}

/**
 * Attempt a minimal screen capture and remember whether it worked. Returns true when at least one
 * source came back. On macOS this ALSO registers the app with TCC and raises the system prompt, which is
 * why it is called during onboarding there rather than silently at boot.
 */
export async function probeScreenCapture(): Promise<boolean> {
  try {
    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: { width: 1, height: 1 }
    })
    screenProbeResult = sources.length > 0 ? 'granted' : 'denied'
    return sources.length > 0
  } catch {
    // A throw here is the OS refusing the capture, which is exactly a denial.
    screenProbeResult = 'denied'
    return false
  }
}

/** Set by macStatus: the last microphone read was 'restricted' (a profile or parental control, which no prompt or
 *  pane can lift). Kept from the same read so reporting it costs no second call. */
let lastMicRestricted = false

function macStatus(accessType: 'microphone' | 'camera' | 'screen'): PermissionStatus {
  if (systemPreferences.getMediaAccessStatus) {
    const s = systemPreferences.getMediaAccessStatus(accessType)
    if (accessType === 'microphone') lastMicRestricted = s === 'restricted'
    if (s === 'granted') return 'granted'
    // 'restricted' is a profile or parental control the person cannot lift from here: it reads as blocked, never
    // as a prompt that would do nothing (D1-5).
    if (s === 'denied' || s === 'restricted') return 'denied'
  }
  return 'unknown'
}

function windowsMicStatus(): PermissionStatus {
  // systemPreferences.getMediaAccessStatus('microphone') is supported on win32 as well as darwin
  // (electron.d.ts marks it `@platform win32,darwin`) — it reads the Windows privacy toggle directly,
  // mapped the same way as the macOS path (macStatus above). It stays 'not-determined' (-> 'unknown')
  // until the app has actually attempted a capture once; the renderer probes via getUserMedia for that.
  return macStatus('microphone')
}

export function windowsScreenStatus(): PermissionStatus {
  // Windows exposes no queryable screen-capture permission, so the only honest answer is whatever an
  // actual capture attempt produced (probeScreenCapture, run at startup). Unprobed stays 'unknown' —
  // never assume 'granted', or the readiness UI would promise a capability it has not demonstrated.
  return screenProbeResult ?? 'unknown'
}

/** Current native speech permission statuses, without diagnosis reads, capture probes, or cached grants. */
export function getNativeSpeechPermissions(): Pick<PlatformPermissions, 'microphone' | 'screenRecording'> {
  const nativeStatus = (kind: 'microphone' | 'screen'): PermissionStatus => {
    try {
      return macStatus(kind)
    } catch {
      return 'unknown'
    }
  }
  if (process.platform === 'darwin') {
    return { microphone: nativeStatus('microphone'), screenRecording: nativeStatus('screen') }
  }
  if (process.platform === 'win32') {
    // No native static screen status exists on Windows; the caller owns the separate capture grant.
    return { microphone: nativeStatus('microphone'), screenRecording: 'unknown' }
  }
  return { microphone: 'not-required', screenRecording: 'not-required' }
}

/** Read-only Accessibility trust: the prompt flag is never passed, so this can never raise a system prompt. */
function macAccessibilityStatus(): PermissionStatus {
  try {
    return systemPreferences.isTrustedAccessibilityClient(false) ? 'granted' : 'denied'
  } catch {
    return 'unknown'
  }
}

export function getPlatformPermissions(): PlatformPermissions {
  const base = basePlatformPermissions()
  return screenDiagnosisProvider ? { ...base, ...screenDiagnosisProvider() } : base
}

function basePlatformPermissions(): PlatformPermissions {
  if (process.platform === 'darwin') {
    // The TCC status is authoritative on macOS. Fall back to probe evidence only when TCC is
    // non-committal ('not-determined' → 'unknown'), so a successful capture still reads as ready.
    const screen = macStatus('screen')
    const microphone = macStatus('microphone')
    return {
      microphone,
      ...(lastMicRestricted ? { microphoneRestricted: true } : {}),
      screenRecording: screen === 'unknown' ? (screenProbeResult ?? 'unknown') : screen,
      accessibility: macAccessibilityStatus()
    }
  }
  if (process.platform === 'win32') {
    const microphone = windowsMicStatus()
    return {
      microphone,
      ...(lastMicRestricted ? { microphoneRestricted: true } : {}),
      screenRecording: windowsScreenStatus()
    }
  }
  return {
    microphone: 'not-required',
    screenRecording: 'not-required'
  }
}
