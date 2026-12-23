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
import { MEETING_AUDIO_OFF_NOTE, MIC_UNAVAILABLE_NOTE } from './listen-notes'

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

export type RightsEntry = 'listen' | 'new-meeting' | 'resume'

/** A refused start is remembered for ten minutes; a grant much later starts nothing nobody is waiting for. */
export const RIGHTS_START_TTL_MS = 10 * 60_000
export type RightsStartMemory = { current: RightsEntry | null; at?: number }

/** Wraps a notifier so a refused start remembers which entry point asked (only the rights message counts). */
export function rememberRights(
  ref: RightsStartMemory,
  entry: RightsEntry,
  notify: (message: string) => void,
  now: () => number = Date.now
): (message: string) => void {
  return (message) => {
    if (isListenRightsNotice(message)) {
      ref.current = entry
      ref.at = now()
    }
    notify(message)
  }
}

/**
 * Meeting audio turned Ready: run the CURRENT handler of the entry point that was refused (a refused Resume resumes,
 * it does not become a new meeting), once, and only when nothing is listening yet. The memory is spent either way.
 */
export function runPendingStart(
  ref: RightsStartMemory,
  handlers: Record<RightsEntry, () => void>,
  listening: boolean,
  now: () => number = Date.now
): void {
  const stale = ref.current !== null && ref.at !== undefined && now() - ref.at > RIGHTS_START_TTL_MS
  const entry = ref.current ?? 'listen'
  ref.current = null
  if (!listening && !stale) handlers[entry]()
}

/**
 * "Use microphone only" on the rights message: the next start skips the rights check (`sourceFor`, its only
 * reader) and runs on the saved "Listen to" choice, so meeting audio fails to open and the app says it hears the
 * microphone only. A "them only" choice has no other side to open, so that start takes the microphone.
 */
export function createMicOnlyOnce(now: () => number = Date.now) {
  let until = 0
  return {
    arm: (): void => {
      until = now() + RIGHTS_START_TTL_MS
    },
    disarm: (): void => {
      until = 0
    },
    sourceFor: <S extends string>(saved: S | undefined): S | 'mic' | 'both' =>
      until > now() ? 'mic' : (saved ?? 'both'),
    /** The settings this meeting starts with; the saved choice is never written. */
    forMeeting: <T extends { audioSource?: string } | null | undefined>(settings: T): T =>
      until > now() && settings?.audioSource === 'system' ? { ...settings, audioSource: 'mic' } : settings,
    spend: <S>(source: S): S => {
      until = 0
      return source
    }
  }
}

/** The company fixed "them only": the microphone is not the person's to trade in, so no button offers it. */
export const micOnlyBarred = (settings: { audioSource?: string; managedKeys?: string[] } | null | undefined): boolean =>
  settings?.audioSource === 'system' && !!settings.managedKeys?.includes('audioSource')

/** Whether the saved "Listen to" still allows the source being asked about: "them only" may run as the microphone. */
export const stillAsksFor = (saved: string | undefined, asked: string): boolean =>
  (saved ?? 'both') === asked || (saved === 'system' && asked === 'mic')

/** True for the Listen notes that mean meeting audio is the problem (not the microphone). */
export function isMeetingAudioNote(message: string): boolean {
  // The mic-missing line names "system audio", but the problem is the microphone.
  if (message === MIC_UNAVAILABLE_NOTE) return false
  if (message === MEETING_AUDIO_OFF_NOTE) return true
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
