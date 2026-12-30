/**
 * Standalone capture (G22): which input-session stops still end a turn that listens in a context of its own, and the
 * microphone slot that turn holds so the Settings meter cannot reopen under it.
 *
 * A capture through the main window dies with it: hide the window, reload it or hand its lease to another owner, and
 * the turn must end. A standalone capture does not. What still ends it is what ends the person's right to speak:
 * signing out, a revoked sign-in, the screen locking, the computer sleeping and the app quitting.
 *
 * The slot is the lease `InputSessionAuthority.start` already grants for an explicit push-to-talk command. That start
 * preempts an ambient Settings probe and then answers the probe's retry with busy. The slot takes the account context
 * in force at that moment: the main window's next microphone check compares the two, and any other value reads as a
 * revoked sign-in. The probe holds the same context, so the preempt is `arbitration-preempted` and not an owner
 * change. The webContents id is not a window.
 */
import type { InputSessionLease, InputSessionStopReason, TrustedInputOwner } from '@shared/input-session'

const ENDS_STANDALONE: ReadonlySet<InputSessionStopReason> = new Set<InputSessionStopReason>([
  'sign-out',
  'auth-revoked',
  'screen-locked',
  'system-suspend',
  'shutdown'
])

export function standaloneStopApplies(reason: InputSessionStopReason): boolean {
  return ENDS_STANDALONE.has(reason)
}

/** Not a BrowserWindow. Revocations for this id are not delivered as if the renderer owned the lease. */
const SLOT_WEB_CONTENTS_ID = 2_147_483_646
const SLOT_FRAME_ID = 'standalone-capture'

/** The lease a standalone hold takes. Purpose `command` is what preempts an ambient probe and then stays busy. */
export const STANDALONE_MIC_SLOT = {
  source: 'push-to-talk',
  purpose: 'command',
  activation: 'explicit'
} as const

export interface StandaloneMicSlot {
  readonly sessionId: string
  readonly revision: number
  readonly owner: TrustedInputOwner
}

export interface StandaloneSlotAuthority {
  readonly activeLease: InputSessionLease | null
  start?(owner: TrustedInputOwner, raw: unknown): { ok: true; lease: InputSessionLease } | { ok: false; reason: string }
  stop?(owner: TrustedInputOwner, raw: unknown): { ok: boolean }
}

export type StandaloneSlotContext = Pick<TrustedInputOwner, 'authSessionGeneration' | 'contextRevision'>

/** The main-owned owner of the slot, in the account context in force now. */
export function standaloneSlotOwner(context: StandaloneSlotContext): TrustedInputOwner {
  return {
    webContentsId: SLOT_WEB_CONTENTS_ID,
    frameId: SLOT_FRAME_ID,
    isTopFrame: true,
    authSessionGeneration: context.authSessionGeneration,
    contextRevision: context.contextRevision
  }
}

/**
 * Take the command slot. A Settings probe is preempted. A wake lease or any explicit lease is left untouched:
 * `start` would preempt every ambient lease, and a wake word is not a meter.
 */
export function holdStandaloneMicSlot(
  authority: StandaloneSlotAuthority,
  context: StandaloneSlotContext
): StandaloneMicSlot | null {
  if (!authority.start) return null
  const current = authority.activeLease
  const probe = current?.activation === 'ambient' && current.source === 'application-probe'
  if (current && !probe) return null
  const owner = standaloneSlotOwner(context)
  const started = authority.start(owner, STANDALONE_MIC_SLOT)
  if (!started.ok) return null
  return { sessionId: started.lease.sessionId, revision: started.lease.revision, owner }
}

/** Drop the slot. False when there was nothing to drop or the authority had already cleared it. */
export function releaseStandaloneMicSlot(authority: StandaloneSlotAuthority, slot: StandaloneMicSlot | null): boolean {
  if (!slot || !authority.stop) return false
  return authority.stop(slot.owner, { sessionId: slot.sessionId }).ok === true
}

/**
 * What the renderer should hear when the slot is released. The meter is waiting on a lease it does not own;
 * `arbitration-preempted` is the only revocation it treats as "the voice turn ended, ask again".
 */
export function standaloneSlotReleaseEvent(slot: StandaloneMicSlot): {
  sessionId: string
  revision: number
  reason: 'arbitration-preempted'
} {
  return { sessionId: slot.sessionId, revision: slot.revision, reason: 'arbitration-preempted' }
}
