/**
 * CAP-41 sealing: join URLs and transcript text are AES-GCM sealed under the existing Operator vault key before they
 * touch D1 (`meeting-claims.ts` only ever sees bytes). Packed as UTF-8 `iv.cipher` (both base64).
 */
import { decryptVault, encryptVault } from './crypto'
import type { SealerPort } from './meeting-claims'

const enc = new TextEncoder()
const dec = new TextDecoder()

export async function sealText(plaintext: string, vaultKey: string): Promise<Uint8Array> {
  const { cipher, iv } = await encryptVault(plaintext, vaultKey)
  return enc.encode(`${iv}.${cipher}`)
}

export async function unsealText(
  sealed: Uint8Array | ArrayBuffer | null | undefined,
  vaultKey: string
): Promise<string | null> {
  if (!sealed) return null
  const [iv, cipher] = dec.decode(sealed instanceof ArrayBuffer ? new Uint8Array(sealed) : sealed).split('.')
  if (!iv || !cipher) return null
  try {
    return await decryptVault(cipher, iv, vaultKey)
  } catch {
    return null
  }
}

export function vaultSealer(vaultKey: string): SealerPort {
  return { seal: (plaintext) => sealText(plaintext, vaultKey) }
}
