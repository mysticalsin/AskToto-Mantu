import { Notification } from 'electron'
import { startQuietMonitor } from './infra/scheduler/quiet-monitor'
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
  type QuietPolicyInput
} from './quiet-policy'
import type {
  QuietAction,
  QuietDeferredBatch,
  QuietMode,
  QuietOutputChannel,
  QuietPolicy
} from '@shared/quiet-mode-settings'

export interface QuietOutputDependencies {
  getQuietMode?: () => QuietMode
  isInCall?: () => boolean
  readScreenShare?: () => QuietPolicyInput['screenShare']
  readFocus?: () => QuietPolicyInput['focus']
  onQuietReleased?: (batch: QuietDeferredBatch) => void
  now?: () => number
  monitorIntervalMs?: number
}

let quietInputReader: (() => QuietPolicyInput) | null = null
let quietOutputGate: ReturnType<typeof createQuietOutputGate> | null = null
let stopMonitor: (() => void) | null = null
let stopSessionEnd: (() => void) | null = null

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

/** Gate for an unsolicited ask turn: a deferred ambient turn is recorded so its release is announced. */
export function quietActionForAsk(channel: QuietOutputChannel): QuietAction {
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
  quietInputReader = () => ({
    quietMode: deps.getQuietMode?.() ?? 'calls-and-screen-sharing',
    inCall: deps.isInCall?.() ?? false,
    screenShare: deps.readScreenShare?.() ?? readScreenShareSignal(),
    focus: deps.readFocus?.() ?? readOsFocusSignal()
  })
  quietOutputGate = createQuietOutputGate({
    now: deps.now ?? Date.now,
    onReleased: (batch) => {
      noteQuietSignals(quietCardSignals(currentQuietInput()))
      deps.onQuietReleased?.(batch)
    }
  })
  stopMonitor?.()
  stopMonitor = null
  stopSessionEnd?.()
  stopSessionEnd = onDeferredSessionEnded(() => {
    const now = deps.now ?? Date.now
    const at = now()
    deps.onQuietReleased?.({ channels: ['proactiveSuggestion', 'autoAnswerCard'], startedAtMs: at, releasedAtMs: at })
  })
  if (deps.isInCall || deps.readScreenShare || deps.readFocus) {
    stopMonitor = startQuietMonitor(() => quietOutputGate?.refresh(currentQuietInput()), deps.monitorIntervalMs ?? 500)
  }
}

/**
 * The one place a native notification is created. Unsolicited ones go through the quiet output gate; a
 * `directRequest` (the owner just asked for it, for example connecting an account) is never suppressed.
 */
export function showQuietNotification(options: {
  title: string
  body: string
  directRequest?: boolean
  /** Updater and other system notices are never held by quiet mode. */
  systemNotice?: boolean
  onClick?: () => void
}): QuietAction {
  if (!Notification.isSupported()) return 'drop'
  const deliver = (): void => {
    const notification = new Notification({ title: options.title, body: options.body })
    if (options.onClick) notification.on('click', options.onClick)
    notification.show()
  }
  if (options.systemNotice === true) {
    deliver()
    return 'allow'
  }
  return submitQuietOutput('toast', options.directRequest === true, deliver)
}

/** The completion notice for a finished audio import. */
export function notifyImportComplete(job: { title: string; recapError?: string }, onClick: () => void): QuietAction {
  const body = job.recapError
    ? `${job.title} transcript is ready. Summary needs a retry.`
    : `${job.title} transcript and summary are ready.`
  return showQuietNotification({ title: 'Import complete', body, onClick })
}
