/**
 * listen-preflight.ts: before Listen starts, ask the capture-rights source of truth whether meeting audio can work.
 * When the source includes the other side of the call (system audio) and macOS has not given this build Screen
 * Recording, Listen does not start as a microphone-only meeting with a red banner: it says so once, with one
 * action ("Turn on Meeting audio", the same flow as onboarding), and starts by itself once the right is Ready.
 * Windows loopback needs no grant, and a microphone-only source never needs one, so both always start.
 * An unreadable permission answer starts Listen: the real capture then decides, as before.
 */
import type { PlatformPermissions } from '@shared/screen-permission'
import { isWindows } from './keys'

/** The one message the start toast shows; the toast recognises it by this exact text. */
export const LISTEN_RIGHTS_MSG = 'Meeting audio is off. Turn it on to hear the other side of the call.'

export function isListenRightsNotice(message: string | null | undefined): boolean {
  return message === LISTEN_RIGHTS_MSG
}

export type ListenPreflightResult = 'start' | 'fix'

export async function listenPreflight(input: {
  source: string
  windows: boolean
  getPermissions: () => Promise<PlatformPermissions>
}): Promise<ListenPreflightResult> {
  if (input.windows || input.source === 'mic') return 'start'
  try {
    const perms = await input.getPermissions()
    const state = perms.screenDiagnosis?.state ?? (perms.screenRecording === 'granted' ? 'granted' : 'not-asked')
    return state === 'granted' ? 'start' : 'fix'
  } catch {
    return 'start'
  }
}

/**
 * Every Listen entry point (the toggle, New meeting, Resume) starts through here: when meeting audio is off the start
 * does not happen mic-only, `notify` gets the one rights message instead (its toast offers "Turn on Meeting audio"),
 * and nothing else is touched (a meeting on screen stays as it is).
 */
export function startUnlessRightsOff(
  source: string | undefined,
  notify: (message: string) => void,
  start: () => void
): void {
  void defaultListenPreflight(source).then((result) => (result === 'fix' ? notify(LISTEN_RIGHTS_MSG) : start()))
}

/** True for the Listen notes that mean meeting audio is the problem (not the microphone). */
export function isMeetingAudioNote(message: string): boolean {
  return /system audio|screen recording|screen[- ]capture permission/i.test(message)
}

/** The production preflight for the Listen toggle: this platform, this audio source, the live permissions. */
export function defaultListenPreflight(source: string | undefined): Promise<ListenPreflightResult> {
  return listenPreflight({
    source: source ?? 'both',
    windows: isWindows,
    getPermissions: () => window.toto.getPermissions()
  })
}
