import {
  bundleFailureUserMessage,
  isRepairRequiredBundleMessage,
  isRetryableBundleMessage
} from '@shared/bundle-response'
import { Cloud, FolderLock, Keyboard, Mic, MonitorUp, Sparkles } from 'lucide-react'
import type { AsrAssetsStatus, PermissionStatus, PlatformPermissions, PublicSettings } from '@shared/ipc'
import { settingsCopyPlatform } from '@shared/encryption-at-rest-copy'

/** Explicit true is Windows and explicit false is a Mac, for tests. Omitted follows this computer. */
export function macAccessibility(windows?: boolean): boolean {
  if (windows === true) return false
  if (windows === false) return true
  return settingsCopyPlatform() === 'mac'
}
import { MEETING_AUDIO_SCREEN_LABEL } from './screen-permission-copy'
import { speechPackSetupRowVisible, type LocalSpeechPackSetting } from './local-speech-pack-policy'

/** Act 3 setup-scan rows: pure status mapping shared by the onboarding setup scene and its tests. */
// 'restart' = permission is actually granted, but this same-session ScreenCaptureKit handle never saw it
// (macOS only applies a fresh Screen Recording grant to the NEXT launch) — needs a relaunch, not a prompt.
// 'blocked' = the OS holds an explicit Deny, which no prompt can undo — only the privacy pane can.
export type SetupRowState = 'checking' | 'loading' | 'ready' | 'action' | 'blocked' | 'restart' | 'skipped'

export interface SetupRow {
  key: string
  label: string
  icon: typeof Sparkles
  state: SetupRowState
  detail?: string
  progress?: number
  /** The row's download is waiting or has stopped, so it offers "Try again" (lean on-device speech only). */
  retry?: boolean
}

export function setupRowsForSpeechPackPolicy(policy: LocalSpeechPackSetting, windows?: boolean): SetupRow[] {
  const macAccess = macAccessibility(windows)
  return [
    ...(speechPackSetupRowVisible(policy)
      ? [{ key: 'asr', label: 'On-device transcription', icon: Sparkles, state: 'checking' } satisfies SetupRow]
      : []),
    { key: 'brain', label: 'Private meeting brain', icon: FolderLock, state: 'checking' },
    { key: 'mic', label: 'Microphone', icon: Mic, state: 'checking' },
    { key: 'access', label: macAccess ? 'Accessibility' : 'Typing and keys', icon: Keyboard, state: 'checking' },
    { key: 'screen', label: MEETING_AUDIO_SCREEN_LABEL, icon: MonitorUp, state: 'checking' },
    { key: 'ai', label: 'Métis AI', icon: Cloud, state: 'checking' }
  ]
}

/** The microphone row for an OS permission status. 'denied' MUST be its own state: getUserMedia never
 *  re-prompts after an explicit Deny and main's requestPermissionsUpfront only asks while the status is
 *  'not-determined', so in that state the row's "Continue" would produce no prompt, no error and no
 *  change — the OS privacy pane is the only way back, exactly as the screen row already offers. */
export function micRowStatus(status: PermissionStatus | undefined): { state: SetupRowState; detail: string } {
  if (status === 'granted') return { state: 'ready', detail: 'granted' }
  // Linux and Windows report this when the OS has no per-app microphone consent. Asking would never finish.
  if (status === 'not-required') return { state: 'ready', detail: 'No permission needed' }
  if (status === 'denied') return { state: 'blocked', detail: 'permission denied' }
  return { state: 'action', detail: 'needs permission' }
}

/**
 * The row for what dictation needs besides the microphone. macOS: Accessibility, which types the dictated text and
 * watches the hold-to-talk key; the app can only open its pane (never prompt, Apple HIG), so anything but a grant is an
 * action. Windows has no such permission, so the row stands for the microphone privacy setting that dictation and
 * hold-to-talk still depend on: a denied microphone is the one thing to fix there.
 */
export function accessRowStatus(
  perms: Pick<PlatformPermissions, 'microphone' | 'accessibility'> | null | undefined,
  windows?: boolean
): { state: SetupRowState; detail: string } {
  if (!macAccessibility(windows)) {
    if (windows !== true && settingsCopyPlatform() === 'linux') {
      return { state: 'ready', detail: 'Nothing extra to allow on this computer.' }
    }
    return perms?.microphone === 'denied'
      ? { state: 'action', detail: 'Windows microphone privacy is off for desktop apps' }
      : { state: 'ready', detail: 'nothing to allow on Windows, microphone privacy is on' }
  }
  if (perms?.accessibility === 'granted' || perms?.accessibility === 'not-required') {
    return { state: 'ready', detail: 'granted' }
  }
  return { state: 'action', detail: 'needs permission' }
}

export const IDLE_ASR_STATUS: AsrAssetsStatus = {
  ready: false,
  status: 'idle',
  progress: 0,
  label: 'Getting transcription files…'
}

/** The setup scan waited ASR_SETUP_FAIL_OPEN_MS and the files are still arriving. This is a slow download,
 *  not a failure: it stays non-terminal so the live poll keeps updating the percentage. */
export function asrStatusWhileStillDownloading(prev?: AsrAssetsStatus | null): AsrAssetsStatus {
  return {
    ready: false,
    status: 'downloading',
    progress: prev?.progress || 0,
    label: 'Transcription files are still downloading. You can continue and finish them in Settings.'
  }
}

/** Act 3 transcription row. Never skip a missing bundle. Immutable package failures explain how to recover. */
export function asrAssetsRowStatus(
  input: AsrAssetsStatus | null | undefined,
  _engine?: PublicSettings['asrEngine']
): { state: SetupRowState; detail: string; progress?: number } {
  const s = input ?? IDLE_ASR_STATUS
  if (s.ready || s.status === 'ready') {
    return {
      state: 'ready',
      detail: 'Speech model files are ready on this device.'
    }
  }
  if (s.status === 'error') {
    return {
      state: 'action',
      detail: s.error || s.label || 'Could not get the transcription files. Try again.'
    }
  }
  if (s.status === 'downloading' || s.status === 'idle') {
    return {
      state: 'loading',
      detail: s.label || 'Getting transcription files…',
      progress: s.progress
    }
  }
  return { state: 'loading', detail: s.label || 'Getting transcription files…', progress: s.progress }
}

/** AgentStatus percent is 0–100. Only a real open interval (0, 1) becomes a determinate %. */
export function setupRowLoadingPercent(progress: number | null | undefined): number | undefined {
  if (progress == null || !Number.isFinite(progress)) return undefined
  if (progress <= 0 || progress >= 1) return undefined
  return Math.round(progress * 100)
}

export function asrRowNeedsRetry(row: Pick<SetupRow, 'state' | 'detail'>): boolean {
  if (row.state !== 'action') return false
  return isRetryableBundleMessage(row.detail)
}

/** A packaged app cannot alter a signed resource bundle. Let the user re-check after installing a repaired build. */
export function asrRowNeedsRepair(row: Pick<SetupRow, 'state' | 'detail'>): boolean {
  return row.state === 'action' && isRepairRequiredBundleMessage(row.detail)
}

/** Ensure / status IPC failure. Never idle. Always Retry. */
export function asrEnsureFailureStatus(err?: unknown): AsrAssetsStatus {
  const message = bundleFailureUserMessage(err)
  return { ready: false, status: 'error', progress: 0, label: message, error: message }
}

/**
 * First-run prefers ready transcription files, but must never spin forever.
 * After ASR_SETUP_FAIL_OPEN_MS (or an ensure error), Continue unlocks; Retry
 * stays on the row. Access/OS prompts must not gate this CTA.
 */
export const ASR_SETUP_FAIL_OPEN_MS = 2_000
/** @deprecated alias — prefer ASR_SETUP_FAIL_OPEN_MS */
export const ASR_SETUP_RETRY_TIMEOUT_MS = ASR_SETUP_FAIL_OPEN_MS

/** First-run may finish from Ready once consent is given; transcription recovery remains available in Settings. */
export function firstRunCanFinish(input: { asrReady: boolean; consent: boolean }): boolean {
  return input.consent
}

/** The setup CTA is always plain "Continue": it is enabled and must not read as a skip. */
export function setupContinueLabel(): string {
  return 'Continue'
}

/** One short note naming what is not ready (microphone, screen) so Continue stays honest; null when nothing needs attention. */
export function setupNotReadyNote(rows: readonly SetupRow[]): string | null {
  const open = rows
    .filter((r) => (r.key === 'mic' || r.key === 'screen') && ['action', 'blocked', 'restart'].includes(r.state))
    .map((r) => r.label)
  return open.length ? `Not ready yet: ${open.join(', ')}. You can finish ${open.length > 1 ? 'them' : 'it'} later in Settings.` : null
}

export function asrStatusIsReady(status: AsrAssetsStatus | null | undefined): boolean {
  return Boolean(status?.ready || status?.status === 'ready')
}

export interface SetupScanSummary {
  scanDone: boolean
  allReady: boolean
}
export function summarizeSetupRows(rows: SetupRow[]): SetupScanSummary {
  const scanDone = rows.length > 0 && rows.every((r) => r.state !== 'checking')
  const allReady = scanDone && rows.every((r) => r.state === 'ready' || r.state === 'skipped')
  return { scanDone, allReady }
}

/**
 * The Métis AI row must resolve, never spin. Settings can still be loading when the scan reaches this row, so it waits a
 * short, bounded time for them and then says plainly that AI is not available yet instead of staying on "checking".
 */
export const AI_ROW_WAIT_MS = 2_000
/** The CLI probe, armed when detection starts, must leave "checking" inside this budget. */
export const AI_PROBE_BUDGET_MS = 8_000

let probeDeadline: number | null = null

/** Arm the clock at the CLI race and return that budget. A later call replaces the deadline.
 *  The race must use the returned milliseconds: time already spent on the setup stagger does not count. */
export function beginAiProbeBudget(now = Date.now(), budgetMs = AI_PROBE_BUDGET_MS): number {
  probeDeadline = now + budgetMs
  return budgetMs
}

/** Drop the clock so a caller that never armed it keeps the original settings grace. */
export function endAiProbeBudget(): void {
  probeDeadline = null
}

/** Milliseconds left in the armed clock, or the full budget when no clock is armed. */
export function aiProbeMsLeft(now = Date.now()): number {
  if (probeDeadline === null) return AI_PROBE_BUDGET_MS
  return Math.max(0, probeDeadline - now)
}

/** Resolve with the probe, or null when it hangs, rejects, or the remaining budget is gone. */
export async function raceWithBudget<T>(probe: Promise<T>, budgetMs: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), Math.max(0, budgetMs))
  })
  try {
    return await Promise.race([probe.then((value) => value, () => null), timeout])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

export async function settleAiRowStatus<S>(
  read: () => S | null | undefined,
  status: (s: S | null | undefined) => { state: SetupRowState; detail: string },
  wait: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
  maxMs = AI_ROW_WAIT_MS
): Promise<{ state: SetupRowState; detail: string }> {
  const step = 150
  const cap = probeDeadline === null ? maxMs : Math.min(maxMs, aiProbeMsLeft())
  for (let waited = 0; read() == null && waited < cap; waited += step) await wait(step)
  const settled = status(read())
  return settled.state === 'checking' ? { state: 'action', detail: 'not available yet: settings did not load' } : settled
}
