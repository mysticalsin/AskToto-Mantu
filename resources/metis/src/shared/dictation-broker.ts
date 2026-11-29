/**
 * Dictation's cloud speech slot. Deepgram Nova-3 stays on the existing broker.
 * It is not an asrEngine value, and meeting Listen does not read this.
 */
export const DICTATION_BROKER_ENGINE = 'deepgram-nova3' as const
export const DICTATION_BROKER_ROUTE = 'deepgram-via-gateway' as const
export const DICTATION_BROKER_MODEL = 'nova-3' as const

/** True only when the saved broker is the Deepgram Nova-3 slot. Anything else is not set up. */
export function dictationBrokerConfigured(
  broker: { transport?: string; engine?: string } | null | undefined
): boolean {
  return broker?.transport === 'broker-v1' && broker.engine === DICTATION_BROKER_ENGINE
}
