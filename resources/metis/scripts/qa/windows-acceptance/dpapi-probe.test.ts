import { createCipheriv, randomBytes } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { UNPROTECT_SCRIPT, classifyUnprotectFailure, decryptV10, extractDpapiBlob, isV10Blob } from './dpapi-probe.mjs'

function v10(key: Buffer, plaintext: string) {
  const nonce = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, nonce)
  const body = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
  return Buffer.concat([Buffer.from('v10'), nonce, body, cipher.getAuthTag()])
}

describe('extractDpapiBlob', () => {
  it('strips the DPAPI prefix from os_crypt.encrypted_key', () => {
    const blob = randomBytes(40)
    const text = JSON.stringify({
      os_crypt: {
        encrypted_key: Buffer.concat([Buffer.from('DPAPI'), blob]).toString('base64')
      }
    })
    expect(extractDpapiBlob(text).equals(blob)).toBe(true)
  })
  it('names what is wrong, without echoing content', () => {
    expect(() => extractDpapiBlob('{')).toThrow('local_state_unparseable')
    expect(() => extractDpapiBlob('{}')).toThrow('local_state_no_master_key')
    expect(() =>
      extractDpapiBlob(
        JSON.stringify({
          os_crypt: {
            encrypted_key: Buffer.from('NOTIT-and-more').toString('base64')
          }
        })
      )
    ).toThrow('master_key_not_dpapi')
  })
})

describe('decryptV10', () => {
  it('round-trips the Chromium OSCrypt envelope', () => {
    const key = randomBytes(32)
    const blob = v10(key, 'acc-qa-dummy-credential')
    expect(isV10Blob(blob)).toBe(true)
    expect(decryptV10(key, blob).toString('utf8')).toBe('acc-qa-dummy-credential')
  })
  it('refuses a wrong key, a non-v10 file and a short key', () => {
    const blob = v10(randomBytes(32), 'x')
    expect(() => decryptV10(randomBytes(32), blob)).toThrow()
    expect(() => decryptV10(randomBytes(32), Buffer.from('ATKAES1 something longer than the header'))).toThrow(
      'file_not_v10'
    )
    expect(() => decryptV10(randomBytes(16), blob)).toThrow('master_key_length')
  })
})

describe('classifyUnprotectFailure', () => {
  it('maps only a CryptographicException to a denial', () => {
    expect(classifyUnprotectFailure('CryptographicException')).toBe('denied')
    expect(classifyUnprotectFailure('FileNotFoundException')).toBe('error')
  })
})

describe('unprotect script', () => {
  it('reports the innermost exception, so a refusal surfaces as CryptographicException and not the PowerShell wrapper', () => {
    expect(UNPROTECT_SCRIPT).toContain('InnerException')
    expect(classifyUnprotectFailure('CryptographicException')).toBe('denied')
    expect(classifyUnprotectFailure('MethodInvocationException')).toBe('error')
  })
})
