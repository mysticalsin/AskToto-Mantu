/**
 * The listen lifecycle the banner is allowed to read.
 * "Listening" is only the state main has admitted. A consent wait, an in-flight start,
 * and a refused start do not claim that recording has begun.
 */
export type ListenPhase = 'idle' | 'awaiting-consent' | 'admitting' | 'listening' | 'failed'

export function deriveListenPhase(input: {
  consentPending: boolean
  admitting: boolean
  admitted: boolean
  capturing?: boolean
  failed: boolean
}): ListenPhase {
  if (input.admitted && (input.capturing ?? true)) return 'listening'
  if (input.failed) return 'failed'
  if (input.admitting || (input.admitted && input.capturing === false)) return 'admitting'
  if (input.consentPending) return 'awaiting-consent'
  return 'idle'
}

/** The banner may say Métis is listening only after main has admitted the start. */
export function bannerClaimsListening(phase: ListenPhase): boolean {
  return phase === 'listening'
}

export function consentBannerTitle(phase: ListenPhase): string {
  if (phase === 'listening') return 'Métis is listening'
  if (phase === 'failed') return 'Métis did not start listening'
  return 'Recording consent'
}

export function consentBannerDetail(phase: ListenPhase): string {
  return bannerClaimsListening(phase)
    ? 'You’re recording other participants. Make sure everyone has consented.'
    : 'Métis is not listening yet. Tell the room before recording starts.'
}
