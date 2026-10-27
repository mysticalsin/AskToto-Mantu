/**
 * NEW-8: Worker -> speech Durable Object internal calls are signed under the `speech-internal` purpose key
 * (derived from the Worker-only root), never the fleet-shared OPERATOR_INGEST_SECRET that legacy devices hold.
 * No root bound (or a root equal to the fleet secret) = nothing is signed and nothing verifies (fail closed).
 */
import { timingSafeEqualHex, hmacHex } from '../hmac'
import { purposeSecret, type PurposeKeyEnv } from '../purpose-keys'

/** The signature to send, or null when no safe key can be derived. */
export async function signSpeechInternal(env: PurposeKeyEnv, tsText: string, body: string): Promise<string | null> {
  const key = await purposeSecret(env, 'speech-internal')
  return key ? hmacHex(key, `${tsText}\n${body}`) : null
}

export async function verifySpeechInternal(
  env: PurposeKeyEnv,
  tsText: string,
  body: string,
  signature: string
): Promise<boolean> {
  const expected = await signSpeechInternal(env, tsText, body)
  return expected !== null && timingSafeEqualHex(expected, signature)
}
