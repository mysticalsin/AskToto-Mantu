/**
 * Standalone dictation (G22): which input-session stops still end a dictation that listens in a context of its own.
 * Pure.
 *
 * A dictation that captures through the main window dies with it: hide the window, reload it or hand its lease to
 * another owner, and the turn must end. A standalone capture holds none of those, so the same events mean nothing to it.
 * What still ends it is what ends the person's right to dictate: signing out, a revoked sign-in, the screen locking, the
 * computer sleeping and the app quitting.
 */
import type { InputSessionStopReason } from '@shared/input-session'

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
