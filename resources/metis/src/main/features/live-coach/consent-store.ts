import type { ConsentState } from '@shared/live-coach/consent'
import type { SealedScope } from '../../infra/storage/sealed-scoped-store'

export interface CoachConsent {
  get(meetingKey: string): Promise<ConsentState>
  set(meetingKey: string, state: 'accepted' | 'refused'): Promise<boolean>
}

export interface CoachConsentStoreDeps {
  io: { read(partitionId: string): Promise<Buffer | null>; write(partitionId: string, data: Buffer): Promise<void> }
  seal(plain: string): Buffer
  open(sealed: Buffer): string
  scope(): SealedScope | null
  now?(): number
}

const inert: CoachConsent = { get: async () => 'unset', set: async () => false }

export function createCoachConsentStore(_deps: CoachConsentStoreDeps): CoachConsent {
  return inert
}

export function createCoachConsent(
  _userDataDir: string,
  _ownerSession: { currentOwnerKey(): string | null; currentTenantKey(): string | null },
  _codec: { seal(plain: string): Buffer; open(sealed: Buffer): string },
  _partition?: () => string | null
): CoachConsent {
  return inert
}
