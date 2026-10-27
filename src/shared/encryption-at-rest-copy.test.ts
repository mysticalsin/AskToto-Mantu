import { describe, expect, it } from 'vitest'
import { apiKeyStorageCopy, encryptionAtRestCopy, profileCredentialStoreName } from './encryption-at-rest-copy'

describe('encryption at rest copy', () => {
  it('macOS copy never claims Keychain or OS protection the local keystore does not give', () => {
    const mac = encryptionAtRestCopy('mac')
    expect(mac).not.toMatch(/keychain/i)
    expect(mac).not.toMatch(/protected by macos/i)
    expect(mac).not.toMatch(/credential store/i)
    expect(apiKeyStorageCopy('mac', true)).not.toMatch(/keychain/i)
  })

  it('macOS copy says plainly the key sits next to the data and is readable by the user’s software', () => {
    const mac = encryptionAtRestCopy('mac')
    expect(mac).toMatch(/key is stored next to/i)
    expect(mac).toMatch(/any (app|process|software)[^.]*running as you/i)
    expect(mac).toMatch(/copies of your meeting files/i)
    expect(mac).toMatch(/not against (other )?software on this Mac/i)
  })

  it('Windows copy stays accurate for its own keystore', () => {
    const win = encryptionAtRestCopy('windows')
    expect(win).toMatch(/Windows credential store/)
    expect(win).not.toMatch(/keychain/i)
    expect(win).not.toMatch(/next to the data/i)
  })

  it('API key storage copy is honest on macOS and unchanged elsewhere', () => {
    expect(apiKeyStorageCopy('mac', true)).toMatch(/next to/i)
    expect(apiKeyStorageCopy('windows', true)).toBe('Stored encrypted on this device.')
    expect(apiKeyStorageCopy('mac', false)).toBe('Stored locally (encryption unavailable).')
  })

  it('macOS copy for a Keychain-held key says so, and still admits other apps running as you can ask for it', () => {
    const mac = encryptionAtRestCopy('mac', true)
    expect(mac).toMatch(/login Keychain/)
    expect(mac).toMatch(/copies of the Métis folder \(backups, sync\) can't be decrypted/)
    expect(mac).toMatch(/Other apps running as you could still ask/)
    expect(mac).not.toMatch(/next to the data/i)
    const note = apiKeyStorageCopy('mac', true, true)
    expect(note).toMatch(/login Keychain/)
    expect(note).toMatch(/could still request it/)
    expect(encryptionAtRestCopy('windows', true)).toBe(encryptionAtRestCopy('windows'))
  })

  it('N-4: the profile-recovery store name only says Keychain when the key really is in the Keychain', () => {
    expect(profileCredentialStoreName('mac', false)).not.toMatch(/keychain/i)
    expect(profileCredentialStoreName('mac', false)).toMatch(/key file/i)
    expect(profileCredentialStoreName('mac', true)).toBe('Keychain')
    expect(profileCredentialStoreName('windows', false)).toBe('Windows credential store')
    expect(profileCredentialStoreName('windows', true)).toBe('Windows credential store')
  })
})
