/**
 * embedded-cloudflare-crypto.ts: the RUNTIME decryptor for the embedded operator enrolment token
 * (embedded-operator-enroll.ts). The name is older: it once also read an embedded Cloudflare key, which no
 * build writes any more. This is the shipped counterpart of the build-time encryptor in
 * scripts/lib/embedded-cloudflare-crypto.mjs; both read the SAME parameters from embedded-key-material.json,
 * and embedded-cloudflare-crypto.test.ts encrypts with the script and decrypts here so the two can never
 * silently drift.
 *
 * Bytecode-safe by construction (docs/DEVELOPMENT.md): node:crypto and the material JSON are STATIC
 * top-level imports — no dynamic import(), which throws under the bytecode-compiled main.
 *
 * SECURITY HONESTY: the passphrase (appId + obfuscationSecret) ships inside the app, so this is
 * OBFUSCATION, not secrecy. Anyone with the binary can re-derive the key and decrypt the blob — it only
 * raises the bar above a plaintext file. Do NOT claim
 * this "cannot be reverse engineered".
 */
import { createDecipheriv, scryptSync } from 'node:crypto'
import material from './embedded-key-material.json'

// Full 16-byte (128-bit) GCM auth tag, pinned and enforced so a truncated tag is never accepted — a short
// tag weakens forgery resistance (semgrep javascript.node-crypto.security.gcm-no-tag-length).
const GCM_TAG_LENGTH = 16

export interface EncryptedCloudflareKeyBlob {
  version?: number
  alg?: string
  kdf?: string
  note?: string
  salt?: string
  iv?: string
  tag?: string
  ciphertext?: string
}

function deriveKey(salt: Buffer): Buffer {
  const { N, r, p, keylen, maxmem } = material.scrypt
  const passphrase = `${material.appId}\u001f${material.obfuscationSecret}`
  return scryptSync(passphrase, salt, keylen, { N, r, p, maxmem })
}

/**
 * Decrypt an encrypted blob back to the plaintext proxy key. Returns the key string on success, or null if
 * the blob is missing fields, is not the encrypted shape, or fails GCM authentication (tampered/corrupt, or
 * produced under different material). NEVER throws — callers run at startup and must degrade to normal
 * onboarding, never crash. NEVER logs the plaintext.
 */
export function decryptEmbeddedBlob(blob: EncryptedCloudflareKeyBlob | null | undefined): string | null {
  if (!blob || typeof blob !== 'object') return null
  const { salt, iv, tag, ciphertext } = blob
  if (!salt || !iv || !tag || !ciphertext) return null
  try {
    const tagBuf = Buffer.from(tag, 'base64')
    if (tagBuf.length !== GCM_TAG_LENGTH) return null // truncated/oversized tag — never accept it
    const key = deriveKey(Buffer.from(salt, 'base64'))
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64'), { authTagLength: GCM_TAG_LENGTH })
    decipher.setAAD(Buffer.from(material.aad, 'utf8'))
    decipher.setAuthTag(tagBuf)
    const out = Buffer.concat([decipher.update(Buffer.from(ciphertext, 'base64')), decipher.final()])
    const plaintext = out.toString('utf8').trim()
    return plaintext || null
  } catch {
    // Wrong material, tampered ciphertext, or a corrupt blob — indistinguishable and all mean "unusable".
    return null
  }
}
