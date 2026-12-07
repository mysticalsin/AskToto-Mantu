/**
 * Whether a failed cloud speech route may continue on the on-device Parakeet backup (LS-2, S8). Pure and content-free:
 * it sees a refusal code, the phase, and the facts the caller read (a verified backup, a bundled model, local speech
 * permitted). The caller decides what to do with a yes; this module never reads state.
 *
 * Eligible codes are conditions where the cloud cannot serve the meeting right now and nothing about the user's
 * choices or Métis's own integrity is at stake. CONSENT is never eligible (the person is shown the consent prompt, as
 * today), and the internal-fault codes stay loud: a fallback must never hide a bug or a refused policy.
 */

export type SpeechRouteFallbackPhase = 'start' | 'mid'

/** TRANSPORT, TIMEOUT, and NOT_READY mean the route cannot serve this meeting right now. */
export const FALLBACK_ELIGIBLE_CODES = [
  'TRANSPORT',
  'TIMEOUT',
  'NOT_READY',
  'NOT_CONFIGURED',
  'DISABLED',
  'AUTH',
  'QUEUE_LIMIT',
  'CLOSED'
] as const

/** Never eligible: the person decides (CONSENT, POLICY) or an internal fault must surface. */
export const FALLBACK_NEVER_CODES = [
  'CONSENT',
  'POLICY',
  'ORDER',
  'STALE',
  'INVALID_REQUEST',
  'QUEUE_STALE',
  'CLOSURE_UNCONFIRMED'
] as const

export type FallbackEligibleCode = (typeof FALLBACK_ELIGIBLE_CODES)[number]

export function isFallbackEligibleCode(code: unknown): code is FallbackEligibleCode {
  return typeof code === 'string' && (FALLBACK_ELIGIBLE_CODES as readonly string[]).includes(code)
}

export function fallbackEligible(input: {
  code: string | null | undefined
  phase: SpeechRouteFallbackPhase
  /** The renderer snapshot `backup.state === 'ready'` (verified pack, runtime ready, not blocked). */
  backupReady: boolean
  /** Bundled Parakeet is already on the machine, so there is no download to wait for. */
  residentModel?: boolean
  /** `assertCloudOnlyAllowsEngine(profile, 'parakeet').ok && localSpeechPack !== 'blocked'`. */
  localAllowed: boolean
}): boolean {
  if (input.phase !== 'start' && input.phase !== 'mid') return false
  const localReady = input.backupReady === true || input.residentModel === true
  if (!localReady || input.localAllowed !== true) return false
  return isFallbackEligibleCode(input.code)
}
