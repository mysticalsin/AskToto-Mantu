import {
  bundleFailureUserMessage,
  isRepairRequiredBundleMessage,
  isRetryableBundleMessage
} from '@shared/bundle-response'
import { Cloud, Cpu, FolderLock, Mic, MonitorUp, Sparkles } from 'lucide-react'
import type { AsrAssetsStatus, ImportAssetsProgress, PermissionStatus, PublicSettings } from '@shared/ipc'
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
}

export function setupRowsForSpeechPackPolicy(policy: LocalSpeechPackSetting): SetupRow[] {
  return [
    ...(speechPackSetupRowVisible(policy)
      ? [{ key: 'asr', label: 'On-device transcription', icon: Sparkles, state: 'checking' } satisfies SetupRow]
      : []),
    { key: 'brain', label: 'Private meeting brain', icon: FolderLock, state: 'checking' },
    { key: 'mic', label: 'Microphone', icon: Mic, state: 'checking' },
    { key: 'screen', label: MEETING_AUDIO_SCREEN_LABEL, icon: MonitorUp, state: 'checking' },
    { key: 'ai', label: 'Métis AI', icon: Cloud, state: 'checking' },
    { key: 'local', label: 'On-device model', icon: Cpu, state: 'checking' }
  ]
}

/** The microphone row for an OS permission status. 'denied' MUST be its own state: getUserMedia never
 *  re-prompts after an explicit Deny and main's requestPermissionsUpfront only asks while the status is
 *  'not-determined', so in that state the row's "Continue" would produce no prompt, no error and no
 *  change — the OS privacy pane is the only way back, exactly as the screen row already offers. */
export function micRowStatus(status: PermissionStatus | undefined): { state: SetupRowState; detail: string } {
  if (status === 'granted') return { state: 'ready', detail: 'granted' }
  if (status === 'denied') return { state: 'blocked', detail: 'permission denied' }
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
  engine?: PublicSettings['asrEngine']
): { state: SetupRowState; detail: string; progress?: number } {
  const s = input ?? IDLE_ASR_STATUS
  if (s.ready || s.status === 'ready') {
    const selected =
      engine === 'parakeet'
        ? 'Parakeet'
        : engine === 'whisper'
          ? 'Whisper base'
          : engine === 'apple'
            ? 'Apple Speech'
            : null
    return {
      state: 'ready',
      detail: `Parakeet + Whisper base files ready.${selected ? ` Selected for live meetings: ${selected}.` : ''}`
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

/** An enabled setup CTA must not look disabled just because permissions need attention. */
export function setupContinueLabel(needsPermissions: boolean): string {
  return needsPermissions ? 'Continue anyway' : 'Continue'
}

export function asrStatusIsReady(status: AsrAssetsStatus | null | undefined): boolean {
  return Boolean(status?.ready || status?.status === 'ready')
}

/** Poll result folded into the current status: never leave ready, never replace error with a non-terminal poll. */
export function nextAsrStatusFromPoll(prev: AsrAssetsStatus, s: AsrAssetsStatus): AsrAssetsStatus {
  if (prev.status === 'error' && s.status !== 'ready' && !s.ready) return prev
  if (asrStatusIsReady(prev)) return asrStatusIsReady(s) ? s : prev
  return s
}

/** Main-process progress push folded into the current status; a late non-ready push never leaves ready. */
export function nextAsrStatusFromPush(prev: AsrAssetsStatus, d: ImportAssetsProgress): AsrAssetsStatus {
  const next: AsrAssetsStatus = { ...d, ready: d.status === 'ready' }
  return asrStatusIsReady(prev) && !next.ready ? prev : next
}

/**
 * The one place onboarding's ASR status is written. Every source (ensure result, status snapshot, poll,
 * progress push, the setup row's push) goes through it, so a stale arrival cannot undo a newer ready.
 * A user's Try again is an attempt: it is stamped, only the newest attempt's result lands, and starting
 * one lifts the ready lock so a genuine later failure or download can show.
 */
export interface AsrStatusTracker {
  readonly current: AsrAssetsStatus
  /** True from `beginAttempt` until that attempt's result is committed. */
  readonly retrying: boolean
  push(d: ImportAssetsProgress): AsrAssetsStatus
  poll(s: AsrAssetsStatus): AsrAssetsStatus
  ensure(s: AsrAssetsStatus): AsrAssetsStatus
  snapshot(s: AsrAssetsStatus): AsrAssetsStatus
  beginAttempt(): number
  retry(s: AsrAssetsStatus, attempt: number): AsrAssetsStatus
  rowPush(d: ImportAssetsProgress): AsrAssetsStatus
}

export function createAsrStatusTracker(
  initial: AsrAssetsStatus,
  onChange: (s: AsrAssetsStatus) => void
): AsrStatusTracker {
  let cur = initial
  let attempt = 0
  let running = false
  let locked = asrStatusIsReady(initial)
  const set = (s: AsrAssetsStatus): AsrAssetsStatus => {
    cur = s
    locked = asrStatusIsReady(s)
    onChange(s)
    return s
  }
  // Ready is a lock, not a state: a new attempt lifts it, and the next ready puts it back.
  const base = (): AsrAssetsStatus => (locked || !asrStatusIsReady(cur) ? cur : IDLE_ASR_STATUS)
  return {
    get current() {
      return cur
    },
    get retrying() {
      return running
    },
    push: (d) => set(nextAsrStatusFromPush(base(), d)),
    poll: (s) => set(nextAsrStatusFromPoll(base(), s)),
    ensure: (s) => set(nextAsrStatusFromPoll(base(), s)),
    snapshot: (s) => set(nextAsrStatusFromPoll(base(), s)),
    beginAttempt: () => {
      running = true
      locked = false
      return ++attempt
    },
    retry: (s, stamp) => {
      if (stamp !== attempt) return cur
      running = false
      // The user's own result replaces an error; only a ready that arrived meanwhile outranks it.
      return asrStatusIsReady(base()) && !asrStatusIsReady(s) ? cur : set(s)
    },
    rowPush: (d) => set(nextAsrStatusFromPush(base(), d))
  }
}

/** One status poll folded into the tracker; a poll that resolves after its effect was disposed is dropped. */
export async function pollAsrStatus(
  tracker: AsrStatusTracker,
  fetchStatus: () => Promise<AsrAssetsStatus>,
  live: () => boolean
): Promise<void> {
  const s = await fetchStatus().catch(() => null)
  if (!s || !live()) return
  tracker.poll(s)
}

/**
 * The setup scan's first status read: the real status, or after `timeoutMs` a "still downloading" placeholder.
 * Returns the status the setup row should show.
 */
export async function raceAsrSnapshot(
  tracker: AsrStatusTracker,
  status: Promise<AsrAssetsStatus>,
  live: () => boolean,
  timeoutMs = ASR_SETUP_FAIL_OPEN_MS
): Promise<AsrAssetsStatus> {
  const real = status
    .catch((err) => asrEnsureFailureStatus(err))
    .then((s) => ({ s: s || asrEnsureFailureStatus(), placeholder: false }))
  const slow = new Promise<{ s: AsrAssetsStatus; placeholder: boolean }>((r) =>
    setTimeout(() => r({ s: asrStatusWhileStillDownloading(), placeholder: true }), timeoutMs)
  )
  const { s, placeholder } = await Promise.race([real, slow])
  // Gone, or the placeholder arriving after anything real did: it must never overwrite newer progress.
  if (!live() || (placeholder && tracker.current.status !== 'idle')) return tracker.current
  return tracker.snapshot(s)
}

/** The user's Try again: one ensure, committed as a stamped attempt. */
export async function retryAsrEnsure(
  tracker: AsrStatusTracker,
  ensure: () => Promise<AsrAssetsStatus>
): Promise<AsrAssetsStatus> {
  if (tracker.retrying) return tracker.current
  const attempt = tracker.beginAttempt()
  const s = await ensure().catch((err) => asrEnsureFailureStatus(err))
  return tracker.retry(s, attempt)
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
