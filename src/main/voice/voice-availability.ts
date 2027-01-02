/**
 * Whether command speech for a voice turn may run, decoupled from the meeting engine.
 *
 * Today `commandMicAvailability` refuses unless `asrEngine === 'parakeet'`, so choosing Apple Speech for meetings
 * would silently kill voice actions. Voice actions always recognize with the bundled Parakeet, whatever engine a
 * meeting uses. The engine now matters only when it is not Parakeet: then the Parakeet model must be present.
 */
import type { CommandMicAvailabilityResult } from '@shared/command-speech'

export interface CommandSpeechAvailabilityInput {
  readonly authenticated: boolean
  /** False under a managed cloud-only profile that blocks local speech. */
  readonly localSpeechAllowed: boolean
  readonly asrEngine: string
  /** The cached, last-known presence of the Parakeet model files. */
  readonly parakeetPresent: boolean
  /**
   * The lean on-device backup (LS-2), or 'not-applicable' on a full package that bundles Parakeet. Lean has no other
   * source of the model: 'ready' is usable, 'downloading' is on its way, and 'unavailable' (failed, off, blocked,
   * waiting for space) is not.
   */
  readonly parakeetBackup?: 'ready' | 'downloading' | 'unavailable' | 'not-applicable'
  /** The cached, last-known presence of the selected Cohere, TinyASR or Whisper model. */
  readonly coherePresent?: boolean
}

export function commandSpeechAvailability(input: CommandSpeechAvailabilityInput): CommandMicAvailabilityResult {
  if (!input.authenticated) return { ok: false, reason: 'unauthorized' }
  if (!input.localSpeechAllowed) return { ok: false, reason: 'policy_blocked' }
  if (['cohere', 'tinyasr', 'whisper'].includes(input.asrEngine) && input.coherePresent) return { ok: true }
  const backup = input.parakeetBackup ?? 'not-applicable'
  if (backup === 'ready') return { ok: true }
  if (backup === 'downloading') return { ok: false, reason: 'model_downloading' }
  if (backup === 'unavailable') return { ok: false, reason: 'not_installed' }
  // Full packages fetch the Parakeet model on demand.
  if (input.parakeetPresent) return { ok: true }
  if (input.asrEngine === 'parakeet') return { ok: true }
  if (['cohere', 'tinyasr'].includes(input.asrEngine) && input.coherePresent !== false) return { ok: true }
  return { ok: false, reason: 'unsupported_engine' }
}

/** A synchronous view of an async engine-presence probe, so sync authority checks can read it. */
export function createCoherePresence(probe: () => Promise<boolean>): {
  get(): boolean
  refresh(): Promise<boolean>
} {
  return createParakeetPresence(probe)
}

/** A synchronous view of an async presence probe, so sync authority checks can read it. */
export function createParakeetPresence(probe: () => Promise<boolean>): {
  get(): boolean
  refresh(): Promise<boolean>
} {
  let present = false
  let inFlight: Promise<boolean> | null = null
  return {
    get: () => present,
    refresh: () => {
      inFlight ??= probe()
        .catch(() => false)
        .then((value) => {
          present = value
          return value
        })
        .finally(() => {
          inFlight = null
        })
      return inFlight
    }
  }
}
