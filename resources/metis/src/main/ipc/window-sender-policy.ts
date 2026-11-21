import { LIVE_COACH_IPC } from '@shared/live-coach/analysis'
import { decideChannelSender, type SenderWindow } from '@shared/window-sender-policy'
import { SenderRefusal } from './sender-auth'

export interface PolicyEvent {
  readonly sender: object
  readonly senderFrame?: { readonly parent: unknown | null; readonly url: string } | null
}

export interface WindowSenderDeps {
  mainSender(event: PolicyEvent): boolean
  coachSender(event: PolicyEvent): boolean
  onboardingLive(): boolean
  appSender(event: PolicyEvent): boolean
  onDenied?(reason: 'sender' | 'frame'): void
}

let deps: WindowSenderDeps | null = null

export function installWindowSenderPolicy(next: WindowSenderDeps): void {
  deps = next
}

export function resetWindowSenderPolicy(): void {
  deps = null
}

function refusal(channel: string): Error {
  if (channel === LIVE_COACH_IPC.orgStatus) return new SenderRefusal('wrong-window', 'live-coach.org-status')
  return new Error('IPC denied: sender is not the main window')
}

function classify(event: PolicyEvent): SenderWindow {
  const current = deps
  if (!current) return 'unknown'
  if (current.coachSender(event)) return 'coach-pin'
  if (current.mainSender(event)) return current.onboardingLive() ? 'onboarding' : 'main'
  if (current.appSender(event)) return 'app'
  return 'unknown'
}

/**
 * True when this allowlist accepted the sender. False when the policy is not installed, so the
 * caller keeps its existing main-window gate. A refusal throws and never falls through.
 */
export function assertListedRead(event: PolicyEvent, channel: string): boolean {
  if (!deps) return false
  const frame = event.senderFrame
  if (!frame || frame.parent !== null) {
    deps.onDenied?.('frame')
    throw refusal(channel)
  }
  const window = classify(event)
  if (decideChannelSender(window, channel) === 'allow') return true
  deps.onDenied?.('sender')
  throw refusal(channel)
}
