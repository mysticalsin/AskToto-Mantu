import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  apiKeyStorageCopy,
  dustCredentialStoreName,
  encryptionAtRestCopy,
  profileCredentialStoreName,
  settingsCopyPlatform
} from './encryption-at-rest-copy'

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

  it('every variant stays under 50 words', () => {
    for (const copy of [
      encryptionAtRestCopy('mac'),
      encryptionAtRestCopy('mac', true),
      encryptionAtRestCopy('windows'),
      encryptionAtRestCopy('linux')
    ]) {
      expect(copy.split(/\s+/).length).toBeLessThan(50)
    }
  })

  it('does not say transcripts are encrypted when there is no audio', () => {
    for (const copy of [
      encryptionAtRestCopy('linux', false, true),
      encryptionAtRestCopy('mac', false, true),
      encryptionAtRestCopy('mac', true, true),
      encryptionAtRestCopy('windows', false, true)
    ]) {
      expect(copy).not.toMatch(/Encrypts your saved transcripts/)
      expect(copy.split(/\s+/).length).toBeLessThan(50)
    }
    expect(encryptionAtRestCopy('linux', false, true)).toMatch(/any app running as you can read it/)
    expect(encryptionAtRestCopy('linux', false, true)).not.toMatch(/your meeting files/)
    expect(encryptionAtRestCopy('windows', false, true)).toMatch(/Windows credential store/)
    expect(encryptionAtRestCopy('windows', false, true)).not.toMatch(/your files/)
  })

  it('Linux names this computer and does not claim a Mac or a Keychain', () => {
    const linux = encryptionAtRestCopy('linux', true)
    expect(linux).toMatch(/this computer/)
    expect(linux).not.toMatch(/Mac|Keychain/i)
    expect(linux).toMatch(/any app running as you can read it/)
    expect(linux).toMatch(/not in the meetings folder/)
    expect(linux).not.toMatch(/next to them/)
    expect(dustCredentialStoreName('linux')).toBe('the system keyring')
    expect(profileCredentialStoreName('linux')).toBe('the system keyring')
    expect(dustCredentialStoreName('mac')).toBe('Keychain')
    expect(dustCredentialStoreName('windows')).toBe('Windows Credential Manager')
    expect(settingsCopyPlatform('Linux x86_64')).toBe('linux')
    expect(settingsCopyPlatform('MacIntel')).toBe('mac')
    expect(settingsCopyPlatform('Win32')).toBe('windows')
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
    expect(apiKeyStorageCopy('linux', true, true)).not.toMatch(/Keychain/i)
    expect(apiKeyStorageCopy('linux', true, true)).toMatch(/next to it/i)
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

  it('shows the limit on the page, not only in a hint', () => {
    const src = readFileSync(
      new URL('../renderer/src/features/settings/MeetingsTab.tsx', import.meta.url),
      'utf8'
    )
    const start = src.indexOf('label="Encrypt transcripts at rest"')
    const row = src.slice(start, start + 700)
    expect(row).toContain('{encryptionAtRestCopy(settingsCopyPlatform(), settings.masterKeyInKeychain, noAudio)}')
    expect(row).toContain('<p className="m-0 mt-1 text-[11px] leading-snug')
    expect(row).not.toContain('desc={encryptionAtRestCopy')
  })
})
