import type { SenderWindow } from '@shared/window-sender-policy'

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

export function installWindowSenderPolicy(_deps: WindowSenderDeps): void {
  throw new Error('not implemented')
}

export function resetWindowSenderPolicy(): void {
  throw new Error('not implemented')
}

export function assertListedRead(_event: PolicyEvent, _channel: string): boolean {
  throw new Error('not implemented')
}

export type { SenderWindow }
