import { Notification } from 'electron'
import { darwinNoticeActions } from './quiet-notice-actions'
import { startInterval } from './infra/scheduler/timers'
import {
  clearDeferredQuietCard,
  noteQuietSignals,
  onDeferredSessionEnded,
  readDeferralState,
  sessionEndReleased
} from './features/session-context/deferred-quiet-card'
import {
  createQuietOutputGate,
  evaluateQuietPolicy,
  quietCardSignals,
  readOsFocusSignal,
  readScreenShareSignal,
  timeCriticalNoticeAction,
  type QuietPolicyInput
} from './quiet-policy'
import {
  QUIET_OUTPUT_CHANNELS,
  type QuietAction,
  type QuietDeferredBatch,
  type QuietMode,
  type QuietOutputChannel,
  type QuietPolicy
} from '@shared/quiet-mode-settings'

export interface QuietOutputDependencies {
  getQuietMode?: () => QuietMode
  isInCall?: () => boolean
  readScreenShare?: () => QuietPolicyInput['screenShare']
  readFocus?: () => QuietPolicyInput['focus']
  onQuietReleased?: (batch: QuietDeferredBatch) => void
  /** Fired from the existing monitor tick, and only when the evaluated policy actually changes. */
  onQuietPolicyChanged?: (policy: QuietPolicy) => void
  now?: () => number
  monitorIntervalMs?: number
}

let quietInputReader: (() => QuietPolicyInput) | null = null
let quietOutputGate: ReturnType<typeof createQuietOutputGate> | null = null
let stopMonitor: (() => void) | null = null
let stopSessionEnd: (() => void) | null = null

interface HeldNotice {
  title: string
  body: string
  onClick?: () => void
  /** macOS notification buttons. Omitted on other platforms and when the caller passed none. */
  actions?: { text: string }[]
  onAction?: (index: number) => void
  /** Dropped instead of released once held this long: a "starting now" for a finished meeting is wrong. */
  heldForMs?: number
  expiresAtMs?: number
  /** Failed show() attempts. A second failure drops the notice so the quiet monitor cannot spin. */
  attempts?: number
}

const HELD_RELEASE_ATTEMPTS = 2

/** Reminders and import notices deferred for a real share, Always, or text Focus. Not the toast channel. */
let heldNotices: HeldNotice[] = []

function presentQuietNotice(notice: HeldNotice): void {
  const buttons = darwinNoticeActions(notice.actions)
  const notification = new Notification({
    title: notice.title,
    body: notice.body,
    ...(buttons ? { actions: buttons } : {})
  })
  if (notice.onClick) notification.on('click', notice.onClick)
  if (notice.onAction) notification.on('action', (_event, index) => notice.onAction?.(index))
  notification.show()
}

function rememberHeld(notice: HeldNotice, attempts: number): void {
  if (attempts >= HELD_RELEASE_ATTEMPTS) return
  const expiresAtMs = notice.expiresAtMs ?? (notice.heldForMs ? Date.now() + notice.heldForMs : undefined)
  heldNotices.push({
    ...(expiresAtMs ? { expiresAtMs } : {}),
    title: notice.title,
    body: notice.body,
    ...(attempts > 0 ? { attempts } : {}),
    ...(notice.onClick ? { onClick: notice.onClick } : {}),
    ...(notice.actions ? { actions: notice.actions } : {}),
    ...(notice.onAction ? { onAction: notice.onAction } : {})
  })
}

function flushHeldNotices(input: QuietPolicyInput): void {
  if (timeCriticalNoticeAction(input) === 'defer' || heldNotices.length === 0) return
  if (!Notification.isSupported()) return
  const batch = heldNotices
  heldNotices = []
  for (const notice of batch) {
    if (notice.expiresAtMs !== undefined && Date.now() > notice.expiresAtMs) continue
    try {
      presentQuietNotice(notice)
    } catch {
      rememberHeld(notice, (notice.attempts ?? 0) + 1)
    }
  }
}

function isTimeCriticalNotice(options: { ownerNotice?: boolean; onClick?: () => void }): boolean {
  if (options.ownerNotice === true) return true
  if (options.ownerNotice === false) return false
  return typeof options.onClick === 'function'
}

function offerTimeCriticalNotice(options: HeldNotice): QuietAction {
  const input = currentQuietInput()
  if (quietOutputGate) quietOutputGate.refresh(input)
  else flushHeldNotices(input)
  if (timeCriticalNoticeAction(input) !== 'defer') {
    if (!Notification.isSupported()) return 'drop'
    try {
      presentQuietNotice(options)
    } catch (error) {
      rememberHeld(options, 1)
      throw error
    }
    return 'allow'
  }
  rememberHeld(options, 0)
  return 'defer'
}

function policyKey(policy: QuietPolicy): string {
  return QUIET_OUTPUT_CHANNELS.map((channel) => policy[channel]).join('\n')
}

function currentQuietInput(): QuietPolicyInput {
  return (
    quietInputReader?.() ?? {
      quietMode: 'calls-and-screen-sharing',
      inCall: false,
      screenShare: readScreenShareSignal(),
      focus: readOsFocusSignal()
    }
  )
}

export function readQuietPolicy(): QuietPolicy {
  const input = currentQuietInput()
  quietOutputGate?.refresh(input)
  return evaluateQuietPolicy(input)
}

/** Main-owned output gate for asynchronous notifications and unsolicited renderer toasts. */
export function submitQuietOutput(
  channel: QuietOutputChannel,
  directRequest: boolean,
  deliver: () => void
): QuietAction {
  const input = currentQuietInput()
  if (quietOutputGate) return quietOutputGate.offer(channel, input, directRequest, deliver)
  const action = directRequest ? 'allow' : evaluateQuietPolicy(input)[channel]
  if (action === 'allow') deliver()
  return action
}

/**
 * Gate for an unsolicited ask turn: a deferred ambient turn is recorded so its release is announced.
 * A turn prepared unseen is only judged: nothing was to show, so nothing is recorded or announced for it.
 */
export function quietActionForAsk(channel: QuietOutputChannel, prepared = false): QuietAction {
  if (prepared) return readQuietPolicy()[channel]
  const input = currentQuietInput()
  // Session end already released this card. The share reader still returns unknown, which would
  // hold the card again and drop the one replay. Judge that replay as a finished call.
  if (sessionEndReleased()) {
    const shown = readDeferralState().name === 'shown'
    noteQuietSignals({ quiet: false, screenSharing: false })
    const action = evaluateQuietPolicy({
      ...input,
      inCall: false,
      screenShare: { available: true, state: 'not-sharing' }
    })[channel]
    if (action === 'allow' && shown) clearDeferredQuietCard()
    else if (action === 'defer') submitQuietOutput(channel, false, () => {})
    return action
  }
  noteQuietSignals(quietCardSignals(input))
  const action = readQuietPolicy()[channel]
  if (action === 'defer') submitQuietOutput(channel, false, () => {})
  return action
}

export function configureQuietOutput(deps: QuietOutputDependencies): void {
  // Production configures once, before any notice. A later configure starts clear.
  heldNotices = []
  quietInputReader = () => ({
    quietMode: deps.getQuietMode?.() ?? 'calls-and-screen-sharing',
    inCall: deps.isInCall?.() ?? false,
    screenShare: deps.readScreenShare?.() ?? readScreenShareSignal(),
    focus: deps.readFocus?.() ?? readOsFocusSignal()
  })
  const gate = createQuietOutputGate({
    now: deps.now ?? Date.now,
    onReleased: (batch) => {
      noteQuietSignals(quietCardSignals(currentQuietInput()))
      deps.onQuietReleased?.(batch)
    }
  })
  quietOutputGate = {
    offer(channel, input, directRequest, deliver) {
      flushHeldNotices(input)
      return gate.offer(channel, input, directRequest, deliver)
    },
    refresh(input) {
      flushHeldNotices(input)
      gate.refresh(input)
    }
  }
  stopMonitor?.()
  stopMonitor = null
  stopSessionEnd?.()
  stopSessionEnd = onDeferredSessionEnded((_sessionId, channel) => {
    const now = deps.now ?? Date.now
    const at = now()
    deps.onQuietReleased?.({ channels: [channel], startedAtMs: at, releasedAtMs: at })
  })
  if (deps.isInCall || deps.readScreenShare || deps.readFocus) {
    let lastKey: string | null = null
    try {
      lastKey = policyKey(evaluateQuietPolicy(quietInputReader()))
    } catch {
      lastKey = null
    }
    stopMonitor = startInterval(() => {
      let input: QuietPolicyInput
      try {
        input = currentQuietInput()
      } catch {
        return
      }
      try {
        quietOutputGate?.refresh(input)
      } catch {
        /* a failed release must not hide the policy change */
      }
      let policy: QuietPolicy
      try {
        policy = evaluateQuietPolicy(input)
      } catch {
        return
      }
      const key = policyKey(policy)
      if (key === lastKey) return
      try {
        deps.onQuietPolicyChanged?.(policy)
      } catch {
        // A failed push leaves lastKey unchanged so the next tick retries the same policy.
        return
      }
      lastKey = key
    }, deps.monitorIntervalMs ?? 500)
  }
}

/**
 * The one place a native notification is created. Unsolicited ambient toasts go through the quiet output gate; a
 * `directRequest` (the owner just asked for it, for example connecting an account) is never suppressed.
 * Meeting reminders reach this with a click target and no new flag. That click, or `ownerNotice`, uses the coach
 * hold and keeps the title, body and click so a real deferral can be shown once on release.
 */
export function showQuietNotification(options: {
  title: string
  body: string
  directRequest?: boolean
  /** Updater and other system notices are never held by quiet mode. */
  systemNotice?: boolean
  /** Import completion sets this. A click target selects the same rule when the flag is omitted. */
  ownerNotice?: boolean
  /** A time-bound notice: if quiet mode holds it longer than this, it is dropped. */
  heldForMs?: number
  onClick?: () => void
  /** Buttons on the notification (macOS only); `onAction` receives the index of the one pressed. */
  actions?: { text: string }[]
  onAction?: (index: number) => void
}): QuietAction {
  if (options.systemNotice === true) {
    if (!Notification.isSupported()) return 'drop'
    presentQuietNotice(options)
    return 'allow'
  }
  if (options.directRequest === true) {
    if (!Notification.isSupported()) return 'drop'
    return submitQuietOutput('toast', true, () => presentQuietNotice(options))
  }
  if (isTimeCriticalNotice(options)) return offerTimeCriticalNotice(options)
  if (!Notification.isSupported()) return 'drop'
  return submitQuietOutput('toast', false, () => presentQuietNotice(options))
}

/** The completion notice for a finished audio import. */
export function notifyImportComplete(job: { title: string; recapError?: string }, onClick: () => void): QuietAction {
  const body = job.recapError
    ? `${job.title} transcript is ready. Summary needs a retry.`
    : `${job.title} transcript and summary are ready.`
  return showQuietNotification({ title: 'Import complete', body, onClick, ownerNotice: true })
}
