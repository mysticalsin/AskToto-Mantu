/**
 * CAP-41 sealing: join URLs and transcript text are AES-GCM sealed under the existing Operator vault key before they
 * touch D1 (`meeting-claims.ts` only ever sees bytes). Packed as UTF-8 `iv.cipher` (both base64).
 */
import { decryptVault, encryptVault } from './crypto'
import type { SealerPort } from './meeting-claims'

const enc = new TextEncoder()
const dec = new TextDecoder()

/** The row identity a delivery package is bound to (CAP41-S4): a blob copied onto another person's or channel's
 *  row (or another meeting's) no longer decrypts. Fields are JSON-encoded so `|` inside one cannot shift a boundary. */
export function packageSealAad(meetingKey: string, userId: string, channel: string): string {
  return JSON.stringify(['pkg', meetingKey, userId, channel])
}

/** With `aad` the blob is `v2.iv.cipher` and AES-GCM authenticates the row identity; without, the historic
 *  `iv.cipher` form (still produced for rows with no stable identity at seal time, e.g. join URLs and chunks). */
export async function sealText(plaintext: string, vaultKey: string, aad?: string): Promise<Uint8Array> {
  const { cipher, iv } = await encryptVault(plaintext, vaultKey, aad)
  return enc.encode(aad === undefined ? `${iv}.${cipher}` : `v2.${iv}.${cipher}`)
}

/** A `v2` blob only opens with the exact `aad` it was sealed under. A pre-binding `iv.cipher` blob still opens
 *  (migration: such rows are short-lived and are deleted on ack / send / retention). */
export async function unsealText(
  sealed: Uint8Array | ArrayBuffer | null | undefined,
  vaultKey: string,
  aad?: string
): Promise<string | null> {
  if (!sealed) return null
  const parts = dec.decode(sealed instanceof ArrayBuffer ? new Uint8Array(sealed) : sealed).split('.')
  try {
    if (parts.length === 3 && parts[0] === 'v2') {
      const [, iv, cipher] = parts
      return iv && cipher && aad !== undefined ? await decryptVault(cipher, iv, vaultKey, aad) : null
    }
    const [iv, cipher] = parts
    return parts.length === 2 && iv && cipher ? await decryptVault(cipher, iv, vaultKey) : null
  } catch {
    return null
  }
}

export function vaultSealer(vaultKey: string): SealerPort {
  return { seal: (plaintext) => sealText(plaintext, vaultKey) }
}
