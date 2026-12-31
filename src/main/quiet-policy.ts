import type { QuietMode } from '@shared/quiet-mode-settings'
import {
  QUIET_OUTPUT_CHANNELS,
  type QuietAction,
  type QuietDeferredBatch,
  type QuietOutputChannel,
  type QuietPolicy
} from '@shared/quiet-mode-settings'

export type { QuietAction, QuietDeferredBatch, QuietOutputChannel, QuietPolicy } from '@shared/quiet-mode-settings'
export type QuietFocusSignal = 'active' | 'inactive' | 'unknown'

export interface QuietPolicyInput {
  quietMode: QuietMode
  /** Main's accepted meeting reservation is the existing in-call signal. */
  inCall: boolean
  /** A present but unreadable signal is handled conservatively; an absent signal carries the stated assumption. */
  screenShare: { available: boolean; state: 'sharing' | 'not-sharing' | 'unknown' }
  /** Text and voice are independent so OS Focus can quiet them separately. */
  focus: { voice: QuietFocusSignal; text: QuietFocusSignal }
}

const ALL_QUIET: QuietPolicy = {
  toast: 'defer',
  sound: 'drop',
  proactiveSuggestion: 'defer',
  autoAnswerCard: 'defer',
  coachCue: 'defer'
}

/**
 * Unknown counts as possibly sharing. Only an explicit not-sharing reading is clear.
 * A live call still defers.
 * Updater notices do not use this gate.
 */
export function screenShareActive(screenShare: QuietPolicyInput['screenShare']): boolean {
  return screenShare.state !== 'not-sharing'
}

/** What the deferral machine needs from the quiet policy: whether a card is held, and whether a share is on. */
export function quietCardSignals(input: QuietPolicyInput): { quiet: boolean; screenSharing: boolean } {
  const policy = evaluateQuietPolicy(input)
  const screenSharing = screenShareActive(input.screenShare)
  return {
    screenSharing,
    quiet: policy.proactiveSuggestion !== 'allow' || policy.autoAnswerCard !== 'allow'
  }
}

/** Always, a share the OS reports as live, or text Focus. A call or an unreadable share does not qualify. */
function reportedQuietHold(input: QuietPolicyInput): boolean {
  const shareReported = input.screenShare.available && input.screenShare.state !== 'not-sharing'
  return input.quietMode === 'always' || shareReported || input.focus.text === 'active'
}

/** Meeting reminders and import notices. Same hold as a coach cue. */
export function timeCriticalNoticeAction(input: QuietPolicyInput): QuietAction {
  return reportedQuietHold(input) ? 'defer' : 'allow'
}

/** Pure policy: direct owner requests bypass this result at the output gate. */
export function evaluateQuietPolicy(input: QuietPolicyInput): QuietPolicy {
  // ASSUMED: an unavailable OS Focus reader cannot be used as a quiet signal; only a readable active state suppresses.
  const shareActive = screenShareActive(input.screenShare)
  const callOrShare = input.inCall || shareActive
  const quietText = input.focus.text === 'active'
  // Coach cues exist for calls, so a call alone never holds them: only Always, a share the OS reports as live, or
  // text Focus does. Unlike the other cards, an unreadable share signal does not hold them: the coach window is
  // excluded from capture while Hide is on, and a coach that is held on every machine without the signal is no coach.
  // Meeting reminders and import notices use this same hold (timeCriticalNoticeAction).
  const coachCue: QuietAction = reportedQuietHold(input) ? 'defer' : 'allow'
  if (input.quietMode === 'always' || (input.quietMode === 'calls-and-screen-sharing' && callOrShare)) {
    return { ...ALL_QUIET, coachCue }
  }

  const quietVoice = input.focus.voice === 'active'
  return {
    toast: quietText ? 'defer' : 'allow',
    sound: quietVoice ? 'drop' : 'allow',
    proactiveSuggestion: quietText ? 'defer' : 'allow',
    autoAnswerCard: quietText ? 'defer' : 'allow',
    coachCue
  }
}

export interface QuietOutputGate {
  /** Send a direct owner response or apply the current unsolicited-output decision. */
  offer(channel: QuietOutputChannel, input: QuietPolicyInput, directRequest: boolean, deliver: () => void): QuietAction
  /** Observe call/settings/OS signals and release one coalesced deferred batch on quiet exit. */
  refresh(input: QuietPolicyInput): void
}

/** The cards of a call. Once the call has ended no page shows one, so a card that was held is not owed any more. */
const CALL_CARDS: readonly QuietOutputChannel[] = ['proactiveSuggestion', 'autoAnswerCard']

export function createQuietOutputGate(options: {
  now: () => number
  onReleased: (batch: QuietDeferredBatch) => void
}): QuietOutputGate {
  let wasQuiet = false
  let pendingSince: number | null = null
  const pending = new Set<QuietOutputChannel>()

  const refresh = (input: QuietPolicyInput): void => {
    const policy = evaluateQuietPolicy(input)
    const isQuiet = QUIET_OUTPUT_CHANNELS.some((channel) => policy[channel] !== 'allow')
    if (!input.inCall) for (const card of CALL_CARDS) pending.delete(card)
    if (wasQuiet && !isQuiet && pending.size > 0) {
      const channels = QUIET_OUTPUT_CHANNELS.filter((channel) => pending.has(channel))
      const startedAtMs = pendingSince ?? options.now()
      pending.clear()
      pendingSince = null
      options.onReleased({ channels, startedAtMs, releasedAtMs: options.now() })
    }
    wasQuiet = isQuiet
  }

  return {
    offer(channel, input, directRequest, deliver) {
      refresh(input)
      if (directRequest) {
        deliver()
        return 'allow'
      }
      const action = evaluateQuietPolicy(input)[channel]
      if (action === 'allow') deliver()
      else if (action === 'defer') {
        if (pending.size === 0) pendingSince = options.now()
        pending.add(channel)
      }
      return action
    },
    refresh
  }
}

/** Electron has no supported cross-app macOS Focus reader in this app; UNKNOWN is the typed seam. */
export function readOsFocusSignal(): { voice: QuietFocusSignal; text: QuietFocusSignal } {
  return { voice: 'unknown', text: 'unknown' }
}

const NO_SHARE_SIGNAL: QuietPolicyInput['screenShare'] = { available: false, state: 'unknown' }
let screenShareReader: (() => QuietPolicyInput['screenShare']) | null = null

/** The one place a share signal can be supplied. Only the dev QA harness calls it; `null` puts the stub back. */
export function installScreenShareReader(reader: (() => QuietPolicyInput['screenShare']) | null): void {
  screenShareReader = reader
}

/** No cross-app sharing signal is wired on either OS. Unknown stays a possible share. */
export function readScreenShareSignal(): QuietPolicyInput['screenShare'] {
  return screenShareReader?.() ?? NO_SHARE_SIGNAL
}
