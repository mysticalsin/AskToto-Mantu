/**
 * capture-rights.ts: one model of the four rights Métis needs to hear and see a call, shared by main and the
 * renderer. One row per right (Microphone, Meeting audio, Screen, Accessibility on macOS), one plain status
 * (Ready / Needs your OK / Blocked by your organisation) and ONE button that does the right thing next.
 *
 * Ready is earned: an OS grant is only "granted"; a right turns Ready after its short self-test passed
 * (meeting audio: a tone is heard on the loopback; screen: one frame that is not black or blank). Nothing from
 * a test is recorded or stored.
 *
 * Meeting audio on macOS is bound to a Screen Recording stream (Electron loopback), so its row follows the
 * screen right until that is on. On Windows loopback needs no OS permission at all: only the self-test decides.
 */
import type { PlatformPermissions } from './screen-permission'

export const CAPTURE_RIGHTS_IPC = {
  ask: 'captureRights:ask',
  testScreen: 'captureRights:testScreen'
} as const

export type CaptureRightKind = 'microphone' | 'meetingAudio' | 'screen' | 'accessibility'
export const CAPTURE_RIGHT_KINDS: readonly CaptureRightKind[] = ['microphone', 'meetingAudio', 'screen', 'accessibility']
export type CaptureRightStatus = 'ready' | 'needs-ok' | 'blocked'
export type CaptureRightFix = 'ask' | 'open-settings' | 'reopen' | 'repair' | 'test' | 'none'
export type CaptureTestState = 'idle' | 'running' | 'passed' | 'failed' | 'blocked'
/** What Settings shows for a self-test. `testing` is the in-flight `running` test. */
export type CaptureRowTestPhase = 'idle' | 'testing' | 'passed' | 'failed' | 'blocked'
/** Why a self-test could not run: the system said no, capture was not switched on, or it could not start. */
export type CaptureTestBlock = 'permission' | 'not-armed' | 'unavailable'

export type AskOutcome = 'prompted' | 'opened-settings' | 'renderer-prompt' | 'blocked' | 'none'
export interface AskResult {
  outcome: AskOutcome
}
export interface ScreenTestResult {
  state: 'passed' | 'failed' | 'blocked'
  /** Present when the state is `blocked`. */
  reason?: CaptureTestBlock
}

export interface CaptureRightRow {
  kind: CaptureRightKind
  label: string
  status: CaptureRightStatus
  statusText: string
  fix: CaptureRightFix
  buttonLabel: string | null
  hint: string | null
  /** Present on meeting audio and screen, whose Ready state is a self-test. */
  testState?: CaptureRowTestPhase
}

export interface RightsInput {
  platform: string
  perms: Pick<PlatformPermissions, 'microphone' | 'screenRecording' | 'accessibility' | 'screenDiagnosis'> & {
    microphoneRestricted?: boolean
  }
  tests: { meetingAudio?: CaptureTestState; screen?: CaptureTestState }
  /** The reason behind a `blocked` test, so the row can say what to do instead of looking untested. */
  blocked?: { meetingAudio?: CaptureTestBlock; screen?: CaptureTestBlock }
  /** What the screen already knows: the pane was opened and the person has not switched it on yet. */
  ui?: { waiting?: boolean }
}

const STATUS_TEXT: Record<CaptureRightStatus, string> = {
  ready: 'Ready',
  'needs-ok': 'Needs your OK',
  blocked: 'Blocked by your organisation'
}
const LABEL: Record<CaptureRightKind, string> = {
  microphone: 'Microphone',
  meetingAudio: 'Meeting audio',
  screen: 'Screen',
  accessibility: 'Accessibility'
}
const TURN_ON = 'Turn on Métis, then come back.'
/** Shown under the permission line when this computer has no microphone plugged in. */
export const MICROPHONE_MISSING_HINT = 'No microphone was found. Connect one and try again.'
/** Shown when this computer has no speaker, so the meeting-audio self-test cannot run. */
export const SPEAKER_MISSING_HINT = 'This computer has no speaker output, so meeting audio cannot be tested.'

/**
 * No microphone is the reason this row cannot be used. Do not also say permission is fine.
 * A null count means the list is still unknown, so the permission line stays.
 */
export function withMicrophoneDevices(row: CaptureRightRow, deviceCount: number | null): CaptureRightRow {
  if (row.kind !== 'microphone' || deviceCount !== 0) return row
  return {
    ...row,
    status: 'needs-ok',
    statusText: 'No microphone',
    hint: MICROPHONE_MISSING_HINT,
    fix: 'none',
    buttonLabel: null
  }
}

/** A meeting-audio row cannot be tested when this computer lists no speakers. A null count is still unknown. */
export function withSpeakerDevices(row: CaptureRightRow, deviceCount: number | null): CaptureRightRow {
  if (row.kind !== 'meetingAudio' || deviceCount !== 0) return row
  return {
    ...row,
    status: 'needs-ok',
    statusText: 'No speaker',
    hint: SPEAKER_MISSING_HINT,
    fix: 'none',
    buttonLabel: null
  }
}

/** A screen row cannot be read when this computer has no screen reader. Unknown keeps the test. */
export const SCREEN_READER_MISSING_HINT = 'The screen reader is not on this computer, so the screen cannot be read.'

export function withScreenReader(row: CaptureRightRow, readerOff: boolean): CaptureRightRow {
  if (row.kind !== 'screen' || !readerOff) return row
  return {
    ...row,
    status: 'needs-ok',
    statusText: 'No screen reader',
    hint: SCREEN_READER_MISSING_HINT,
    fix: 'none',
    buttonLabel: null
  }
}
const WAITING_TEXT = 'Waiting for you in System Settings'
const WAITING_HINT = 'Switch on Métis in the list. This page updates by itself.'
const REOPEN_HINT = 'Métis needs to reopen to finish.'

/** True when a macOS version string ("14.4.1") is at least major.minor. Unknown or empty is false. */
export function macAtLeast(version: string, major: number, minor: number): boolean {
  const m = /^(\d+)(?:\.(\d+))?/.exec(version)
  if (!m) return false
  const a = Number(m[1])
  const b = Number(m[2] ?? 0)
  return a > major || (a === major && b >= minor)
}

const MAC_SECURITY = 'x-apple.systempreferences:com.apple.preference.security?'
const MAC_EXTENSION = 'x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?'

/**
 * The exact pane for a right, or null when there is none. Meeting audio uses the Screen Recording pane (that is
 * the switch Electron's loopback needs); only once screen is already on, on macOS 14.4+, does the audio-capture
 * pane become the place to look.
 */
export function captureRightPaneUrl(
  platform: string,
  systemVersion: string,
  kind: CaptureRightKind,
  opts: { screenGranted?: boolean } = {}
): string | null {
  return captureRightPaneUrls(platform, systemVersion, kind, opts)[0] ?? null
}

/**
 * The same pane as a list to try in order: the classic Privacy anchor first, then the System Settings extension
 * id newer macOS versions (13 up, including 27) answer to, then the Privacy & Security page itself so the person
 * always lands somewhere useful if the anchor is not recognised.
 */
export function captureRightPaneUrls(
  platform: string,
  systemVersion: string,
  kind: CaptureRightKind,
  opts: { screenGranted?: boolean } = {}
): string[] {
  if (platform === 'darwin') {
    const anchor =
      kind === 'microphone'
        ? 'Privacy_Microphone'
        : kind === 'accessibility'
          ? 'Privacy_Accessibility'
          : kind === 'meetingAudio' && opts.screenGranted && macAtLeast(systemVersion, 14, 4)
            ? 'Privacy_AudioCapture'
            : 'Privacy_ScreenCapture'
    const urls = [`${MAC_SECURITY}${anchor}`]
    if (macAtLeast(systemVersion, 13, 0)) urls.push(`${MAC_EXTENSION}${anchor}`)
    urls.push(MAC_SECURITY.slice(0, -1))
    return urls
  }
  if (platform === 'win32') {
    if (kind === 'microphone') return ['ms-settings:privacy-microphone']
    if (kind === 'screen') return ['ms-settings:privacy-graphicscaptureprogrammatic']
  }
  return []
}

function row(
  kind: CaptureRightKind,
  status: CaptureRightStatus,
  fix: CaptureRightFix,
  windows: boolean,
  hint: string | null = null
): CaptureRightRow {
  const settings = windows ? 'Open Settings' : 'Open System Settings'
  const button: Record<CaptureRightFix, string | null> = {
    ask: 'Allow',
    'open-settings': settings,
    reopen: 'Reopen now',
    repair: 'Repair',
    test: kind === 'screen' ? 'Test screen' : 'Test meeting audio',
    none: null
  }
  return { kind, label: LABEL[kind], status, statusText: STATUS_TEXT[status], fix, buttonLabel: button[fix], hint }
}

type Perm = RightsInput['perms']

function microphoneRow(perms: Perm, windows: boolean): CaptureRightRow {
  // No OS prompt is not the same as a microphone that works. "Ready" is reserved for a grant.
  if (perms.microphone === 'not-required') {
    return { ...row('microphone', 'ready', 'none', windows), statusText: 'No permission needed' }
  }
  if (perms.microphone === 'granted') return row('microphone', 'ready', 'none', windows)
  if (perms.microphoneRestricted) return row('microphone', 'blocked', 'none', windows, 'Managed by your organisation.')
  if (perms.microphone === 'denied') return row('microphone', 'needs-ok', 'open-settings', windows, TURN_ON)
  return row('microphone', 'needs-ok', 'ask', windows, 'Lets Métis hear your side of the call.')
}

function waitingRow(windows: boolean): CaptureRightRow {
  return { ...row('screen', 'needs-ok', 'open-settings', windows, WAITING_HINT), statusText: WAITING_TEXT }
}

/** What the OS says about Screen Recording on macOS, as one fix (or Ready-pending-test when it is on). */
function macScreenGate(perms: Perm, windows: boolean, waiting = false): CaptureRightRow | null {
  const d = perms.screenDiagnosis
  const state = d?.state ?? (perms.screenRecording === 'granted' ? 'granted' : 'not-asked')
  switch (state) {
    case 'granted':
      return null
    case 'restricted':
      return row('screen', 'blocked', 'none', windows, 'Managed by your organisation.')
    case 'needs-relaunch':
      return { ...row('screen', 'needs-ok', 'reopen', windows, REOPEN_HINT), statusText: 'Needs reopen' }
    case 'denied':
      return waiting ? waitingRow(windows) : row('screen', 'needs-ok', 'open-settings', windows, TURN_ON)
    case 'not-effective':
      return d?.action === 'repair' || d?.action === 'move-to-applications'
        ? row('screen', 'needs-ok', 'repair', windows, 'It looks on, but not for this copy of Métis.')
        : waiting
          ? waitingRow(windows)
          : row('screen', 'needs-ok', 'open-settings', windows, TURN_ON)
    default:
      return row('screen', 'needs-ok', 'ask', windows, 'Lets Métis hear the other side of calls and see your screen.')
  }
}

/** A self-test that could not run: its own sentence and button for the reason, never the "not tested yet" row. */
function blockedRow(
  kind: 'meetingAudio' | 'screen',
  reason: CaptureTestBlock | undefined,
  windows: boolean
): CaptureRightRow {
  const what = kind === 'screen' ? 'your screen' : 'the meeting audio'
  const paneExists = captureRightPaneUrl(windows ? 'win32' : 'darwin', '', kind) !== null
  if (reason === 'permission' && paneExists) {
    return row(kind, 'needs-ok', 'open-settings', windows, `The system would not let Métis capture ${what}. Allow it, then test again.`)
  }
  const hint =
    reason === 'permission'
      ? 'Windows would not let Métis capture the meeting audio. Check your sound settings, then test again.'
      : reason === 'not-armed'
        ? 'Audio capture was not switched on, so nothing was tested. Stop Listening if it is running, then test again.'
        : reason === 'unavailable'
          ? `Métis could not start capturing ${what}, so nothing was tested. Try again.`
          : 'The test could not run. Try again.'
  return { ...row(kind, 'needs-ok', 'test', windows, hint), statusText: 'Could not test' }
}

function publishedPhase(test: CaptureTestState | undefined): CaptureRowTestPhase {
  if (test === 'running') return 'testing'
  if (test === 'passed' || test === 'failed' || test === 'blocked') return test
  return 'idle'
}

function afterGrant(
  kind: 'meetingAudio' | 'screen',
  test: CaptureTestState | undefined,
  windows: boolean,
  reason?: CaptureTestBlock
): CaptureRightRow {
  const stamp = (built: CaptureRightRow): CaptureRightRow => ({ ...built, testState: publishedPhase(test) })
  switch (test) {
    case 'blocked':
      return stamp(blockedRow(kind, reason, windows))
    case 'passed':
      return stamp(row(kind, 'ready', 'none', windows))
    case 'running':
      return stamp(row(kind, 'needs-ok', 'none', windows, 'Testing, this takes a few seconds.'))
    case 'failed':
      if (windows) {
        return stamp(
          row(
            kind,
            'needs-ok',
            'test',
            windows,
            kind === 'meetingAudio'
              ? 'No sound came through. Check your speakers or headset, then test again.'
              : 'Windows returned a blank screen. Check your display, then test again.'
          )
        )
      }
      return stamp(row(kind, 'needs-ok', 'open-settings', windows, TURN_ON))
    default:
      return stamp({ ...row(kind, 'needs-ok', 'test', windows), statusText: 'Not tested' })
  }
}

export function deriveCaptureRights(input: RightsInput): CaptureRightRow[] {
  const { perms, tests } = input
  const windows = input.platform === 'win32'
  const rows: CaptureRightRow[] = [microphoneRow(perms, windows)]
  if (windows) {
    rows.push(afterGrant('meetingAudio', tests.meetingAudio, true, input.blocked?.meetingAudio))
    rows.push(
      perms.screenRecording === 'denied'
        ? row('screen', 'needs-ok', 'open-settings', true, TURN_ON)
        : afterGrant('screen', tests.screen, true, input.blocked?.screen)
    )
    return rows
  }
  const gate = macScreenGate(perms, false, input.ui?.waiting === true)
  rows.push(gate ? { ...gate, kind: 'meetingAudio', label: LABEL.meetingAudio } : afterGrant('meetingAudio', tests.meetingAudio, false, input.blocked?.meetingAudio))
  rows.push(gate ?? afterGrant('screen', tests.screen, false, input.blocked?.screen))
  const ax = perms.accessibility
  rows.push(
    ax === 'granted' || ax === 'not-required'
      ? row('accessibility', 'ready', 'none', false)
      : row('accessibility', 'needs-ok', 'open-settings', false, TURN_ON)
  )
  if (input.platform !== 'linux') return rows
  // Accessibility is a macOS permission. Linux has no pane for it, so the row is not shown.
  return rows
    .filter((item) => item.kind !== 'accessibility')
    .map((item) =>
      item.buttonLabel === 'Open System Settings'
        ? {
            ...item,
            fix: 'none',
            buttonLabel: null,
            hint: 'There is no settings page for this on this computer.'
          }
        : item
    )
}

/**
 * Onboarding shows "Meeting audio & screen" as ONE row: the first right still needing something, else the
 * blocked one, else Ready (only when every self-test passed). The row keeps its own kind so its fix runs.
 */
export function combineCaptureRows(rows: CaptureRightRow[]): CaptureRightRow | null {
  const pair = rows.filter((r) => r.kind === 'meetingAudio' || r.kind === 'screen')
  if (!pair.length) return null
  return pair.find((r) => r.status === 'blocked') ?? pair.find((r) => r.status === 'needs-ok') ?? pair[0]
}

/** The `.app` bundle that contains a macOS executable path, or null when it does not run from one. */
export function appBundlePathFromExec(execPath: string): string | null {
  const i = execPath.indexOf('.app/')
  return i > 0 ? execPath.slice(0, i + 4) : null
}

/** "Metis QA" for "/Applications/Metis QA.app": the name System Settings lists the app under. */
export function appBundleName(bundlePath: string | null | undefined): string {
  const base = (bundlePath ?? '').split('/').pop() ?? ''
  return base.replace(/\.app$/, '') || 'Métis'
}
