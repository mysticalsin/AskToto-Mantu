/**
 * Why a dictation was refused, stopped or failed, and how each cause maps to one machine reason (G22). Pure.
 * The session owns the turn; this file only names things. No text, ever.
 */
import type { InputSessionStopReason } from '@shared/input-session'
import type { ChordRevokeCause } from '../../voice/chord-watcher'
import { DesktopContractError, type DictationTarget } from '../desktop-contract'
import type { DictationTargetUnavailable } from './dictation-ports'

/** Why a dictation was refused before a microphone opened, or stopped or failed afterwards. Machine reasons only. */
export type DictationReason =
  | 'meeting_recording'
  | 'signed_out'
  | 'session_ended'
  | 'onboarding_active'
  | 'speech_unavailable'
  | 'policy_blocked'
  | 'window_hidden'
  | 'capture_busy'
  | 'busy'
  | 'target_unsupported'
  | 'no_target'
  | 'target_not_editable'
  | 'secure_field'
  | 'permission_needed'
  | 'target_changed'
  | 'reconcile_required'
  | 'not_ready'
  | 'microphone_unavailable'
  | 'microphone_denied'
  | 'device_missing'
  | 'device_lost'
  | 'device_busy'
  | 'broker_unconfigured'
  | 'no_speech'
  | 'recognition_unavailable'
  | 'meeting_started'
  | 'screen_locked'
  | 'system_suspend'
  | 'renderer_reset'
  | 'timeout'
  | 'insertion_unsupported'
  | 'insertion_failed'
  /** The words could not be typed into the field, so they were copied for the person to paste. */
  | 'copied_instead'

export function reasonForHardStop(reason: InputSessionStopReason): DictationReason | null {
  switch (reason) {
    case 'screen-locked':
      return 'screen_locked'
    case 'system-suspend':
      return 'system_suspend'
    case 'sign-out':
    case 'auth-revoked':
      return 'session_ended'
    case 'renderer-reset':
    case 'owner-replaced':
      return 'renderer_reset'
    case 'cancelled':
      return 'timeout'
    default:
      return null
  }
}

export function reasonForRevoke(cause: ChordRevokeCause): DictationReason | null {
  switch (cause) {
    case 'lock':
      return 'screen_locked'
    case 'suspend':
      return 'system_suspend'
    case 'sign-out':
      return 'session_ended'
    case 'meeting-started':
      return 'meeting_started'
    case 'helper-lost':
      return 'not_ready'
    default:
      return null
  }
}

export function reasonForUnavailable(reason: DictationTargetUnavailable): DictationReason {
  switch (reason) {
    case 'unsupported':
      return 'target_unsupported'
    case 'no_focus':
      return 'no_target'
    case 'secure_field':
      return 'secure_field'
    case 'permission':
      return 'permission_needed'
  }
}

export function reasonForGuardError(error: unknown): DictationReason {
  const code = error instanceof DesktopContractError ? error.code : ''
  switch (code) {
    case 'DICTATION_TARGET_CHANGED':
      return 'target_changed'
    case 'TARGET_STALE':
    case 'TARGET_SCHEMA':
    case 'TARGET_ID':
    case 'TARGET_REVISION':
      return 'no_target'
    case 'TARGET_NOT_ALLOWED':
      return 'target_not_editable'
    case 'INSERTION_RECONCILIATION_REQUIRED':
      return 'reconcile_required'
    case 'PERMISSION_DENIED':
      return 'permission_needed'
    case 'CONTEXT_CHANGED':
    case 'DICTATION_REVOKED':
      return 'session_ended'
    default:
      return 'not_ready'
  }
}

/** A secure or non-editable field is named for what it is before the guard sees it. */
export function reasonForTarget(target: DictationTarget): DictationReason | null {
  if (target.secure) return 'secure_field'
  if (!target.editable) return 'target_not_editable'
  return null
}

/**
 * The failures after which the recognized words are still worth handing over: the field could not take them, and nothing
 * was typed. Never a secure field, never an uncertain write (the words may already be in the field), never a failure
 * before there were words.
 */
const RESCUABLE: ReadonlySet<DictationReason> = new Set([
  'target_unsupported',
  'no_target',
  'target_not_editable',
  'permission_needed',
  'target_changed',
  'reconcile_required',
  'insertion_unsupported',
  'insertion_failed'
])

export const isRescuable = (reason: DictationReason): boolean => RESCUABLE.has(reason)
