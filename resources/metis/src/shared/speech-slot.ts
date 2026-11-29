import { DEFAULT_BROKER_SPEECH_SETTINGS, type BrokerSpeechSettings } from './broker-speech-settings'
import { isCloudOnlyProfile, resolveEnterpriseLiveProfile } from './enterprise-live-profile'

/** One user-facing choice: on-device Parakeet, or Nova-3 through the existing broker. */
export type SpeechSlot = 'local' | 'cloud'

export function resolveSpeechSlot(input: {
  brokerSpeech?: { transport?: string; engine?: string } | null
  enterpriseLive?: unknown
  cloudSttProvider?: unknown
}): SpeechSlot {
  const broker = input.brokerSpeech
  if (broker?.transport === 'broker-v1' && broker.engine === 'deepgram-nova3') return 'cloud'
  if (isCloudOnlyProfile(resolveEnterpriseLiveProfile(input.enterpriseLive ?? {}))) return 'cloud'
  return 'local'
}

/** The approved-route list is the cloud-only profile's control. The slot replaces it for everyone else. */
export function showApprovedSpeechRoutes(enterpriseLive: unknown): boolean {
  return isCloudOnlyProfile(resolveEnterpriseLiveProfile(enterpriseLive ?? {}))
}

type SpeechSlotPatch =
  | { brokerSpeech: BrokerSpeechSettings }
  | { asrEngine: 'parakeet'; brokerSpeech: BrokerSpeechSettings }

/**
 * Settings written when the person moves the slot. Cloud uses the broker; the credential stays in the
 * existing store and is not part of this patch. Local returns to Parakeet.
 */
export function speechSlotPatch(slot: SpeechSlot, options?: { keepOnDeviceEngine?: boolean }): SpeechSlotPatch {
  if (slot === 'cloud') return { brokerSpeech: { transport: 'broker-v1', engine: 'deepgram-nova3' } }
  if (slot === 'local') {
    const brokerSpeech = { ...DEFAULT_BROKER_SPEECH_SETTINGS }
    if (options?.keepOnDeviceEngine) return { brokerSpeech }
    return { asrEngine: 'parakeet', brokerSpeech }
  }
  throw new Error('speech slot must be local or cloud')
}

/** The settings control. A managed broker cannot move. A managed on-device engine is left as the admin set it. */
export function speechSlotPatchForManaged(
  value: string,
  managedKeys: readonly string[] | null | undefined
): SpeechSlotPatch | null {
  const keys = Array.isArray(managedKeys) ? managedKeys : []
  if (keys.includes('brokerSpeech')) return null
  if (value !== 'local' && value !== 'cloud') return null
  return speechSlotPatch(value, { keepOnDeviceEngine: keys.includes('asrEngine') })
}
