/** AES-GCM prompt encryption + Ed25519 skill-pack signatures. WebCrypto only. */

const enc = new TextEncoder()
const dec = new TextDecoder()

export function bytesToB64(bytes: Uint8Array): string {
  let s = ''
  for (const b of bytes) s += String.fromCharCode(b)
  return btoa(s)
}

export function b64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

export function b64urlToBytes(b64url: string): Uint8Array<ArrayBuffer> {
  const pad = b64url.replace(/-/g, '+').replace(/_/g, '/')
  const padded = pad + '='.repeat((4 - (pad.length % 4)) % 4)
  return b64ToBytes(padded)
}

export function bytesToB64url(bytes: Uint8Array): string {
  return bytesToB64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

async function sha256Hex(data: Uint8Array<ArrayBuffer> | string): Promise<string> {
  const buf = typeof data === 'string' ? enc.encode(data) : data
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', buf))
  return [...digest].map((b) => b.toString(16).padStart(2, '0')).join('')
}

export { sha256Hex }

function decodeAesKey(raw: string, name: string): Uint8Array<ArrayBuffer> {
  const trimmed = raw.trim()
  try {
    const bytes = b64ToBytes(trimmed)
    if (bytes.length === 32) return bytes
  } catch {
    /* fall through */
  }
  throw new Error(`${name} must be 32 bytes, base64`)
}

/** `aad` (additional authenticated data) binds the ciphertext to a context: it is not stored, and decrypting
 *  with a different value fails the GCM tag check. Omitted = the historic, unbound form. */
async function encryptAesGcm(
  plaintext: string,
  keyBytes: Uint8Array<ArrayBuffer>,
  aad?: string
): Promise<{ cipher: string; iv: string }> {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const key = await crypto.subtle.importKey('raw', keyBytes, 'AES-GCM', false, ['encrypt'])
  const params: AesGcmParams = {
    name: 'AES-GCM',
    iv,
    ...(aad === undefined ? {} : { additionalData: enc.encode(aad) })
  }
  const cipher = new Uint8Array(await crypto.subtle.encrypt(params, key, enc.encode(plaintext)))
  return { cipher: bytesToB64(cipher), iv: bytesToB64(iv) }
}

async function decryptAesGcm(
  cipher: string,
  iv: string,
  keyBytes: Uint8Array<ArrayBuffer>,
  aad?: string
): Promise<string> {
  const key = await crypto.subtle.importKey('raw', keyBytes, 'AES-GCM', false, ['decrypt'])
  const params: AesGcmParams = {
    name: 'AES-GCM',
    iv: b64ToBytes(iv),
    ...(aad === undefined ? {} : { additionalData: enc.encode(aad) })
  }
  const plain = await crypto.subtle.decrypt(params, key, b64ToBytes(cipher))
  return dec.decode(plain)
}

export async function encryptPrompt(plaintext: string, keyRaw: string): Promise<{ cipher: string; iv: string }> {
  return encryptAesGcm(plaintext, decodeAesKey(keyRaw, 'OPERATOR_PROMPT_KEY'))
}

export async function decryptPrompt(cipher: string, iv: string, keyRaw: string): Promise<string> {
  return decryptAesGcm(cipher, iv, decodeAesKey(keyRaw, 'OPERATOR_PROMPT_KEY'))
}

export async function encryptVault(
  plaintext: string,
  keyRaw: string,
  aad?: string
): Promise<{ cipher: string; iv: string }> {
  return encryptAesGcm(plaintext, decodeAesKey(keyRaw, 'OPERATOR_VAULT_KEY'), aad)
}

export async function decryptVault(cipher: string, iv: string, keyRaw: string, aad?: string): Promise<string> {
  return decryptAesGcm(cipher, iv, decodeAesKey(keyRaw, 'OPERATOR_VAULT_KEY'), aad)
}

export interface SkillPackPayload {
  skillId: string
  version: string
  sha256: string
  body: string
}

export async function signSkillPack(payload: SkillPackPayload, privateKeyPkcs8Pem: string): Promise<string> {
  const pem = privateKeyPkcs8Pem.includes('BEGIN') ? privateKeyPkcs8Pem : atob(privateKeyPkcs8Pem)
  const pkcs8 = pemToPkcs8(pem)
  const key = await crypto.subtle.importKey('pkcs8', pkcs8, { name: 'Ed25519' }, false, ['sign'])
  const payloadB64 = bytesToB64url(enc.encode(JSON.stringify(payload)))
  const sig = new Uint8Array(await crypto.subtle.sign('Ed25519', key, enc.encode(payloadB64)))
  return `${payloadB64}.${bytesToB64url(sig)}`
}

export async function verifySkillPack(token: string, publicKeyRaw: string): Promise<SkillPackPayload | null> {
  const dot = token.indexOf('.')
  if (dot <= 0 || token.indexOf('.', dot + 1) !== -1) return null
  const payloadB64 = token.slice(0, dot)
  const sigB64 = token.slice(dot + 1)
  try {
    const x = b64urlToBytes(publicKeyRaw)
    const key = await crypto.subtle.importKey('raw', x, { name: 'Ed25519' }, false, ['verify'])
    const ok = await crypto.subtle.verify('Ed25519', key, b64urlToBytes(sigB64), enc.encode(payloadB64))
    if (!ok) return null
    const parsed = JSON.parse(dec.decode(b64urlToBytes(payloadB64))) as SkillPackPayload
    if (!parsed?.skillId || !parsed.version || !parsed.sha256 || typeof parsed.body !== 'string') return null
    return parsed
  } catch {
    return null
  }
}

function pemToPkcs8(pem: string): ArrayBuffer {
  const b64 = pem
    .replace(/-----BEGIN [^-]+-----/, '')
    .replace(/-----END [^-]+-----/, '')
    .replace(/\s+/g, '')
  const bytes = b64ToBytes(b64)
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
}
