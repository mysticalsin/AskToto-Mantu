/**
 * Honest wording for encryption at rest. On macOS Métis forces the local keystore (main/index.ts sets
 * ASKTOTO_LOCAL_KEYSTORE). The AES key then lives in one of two places, and the copy says which:
 *  - the login Keychain (secrets.ts moves it there from userData/secret-key.bin, owner decision 2026-10-26): a copy
 *    of the Métis folder, a backup or a sync cannot be decrypted, but another app running as you could still ask
 *    the Keychain for it;
 *  - userData/secret-key.bin, mode 0600, when the Keychain is unavailable or the profile is an explicit file-keystore
 *    one: readable by any process running as the user. It is then never described as Keychain- or OS-protected.
 * Windows wraps its key with DPAPI via safeStorage, so its wording stays as it was.
 */
export type CopyPlatform = 'mac' | 'windows'

export function encryptionAtRestCopy(platform: CopyPlatform, keyInKeychain = false): string {
  const tail =
    "Métis's own History, search, and follow-up drafting still work normally; only a separate tool reading the raw files directly (outside Métis) would be blocked."
  if (platform === 'windows') {
    return `Locks saved transcripts/notes with the Windows credential store so they're unreadable on disk. On by default. ${tail}`
  }
  if (keyInKeychain) {
    return `Encrypts saved transcripts/notes so a copy of your meeting files is unreadable on its own. On by default. On this Mac the key is kept in your login Keychain, not in Métis's app folder, so copies of the Métis folder (backups, sync) can't be decrypted. Other apps running as you could still ask the Keychain for it. ${tail}`
  }
  return `Encrypts saved transcripts/notes so a copy of your meeting files is unreadable on its own. On by default. On this Mac the key is stored next to the data in Métis's app folder and can be read by any app or process running as you, so this protects against copies of your meeting files, not against other software on this Mac. ${tail}`
}

/** What to tell the user to restore when the encrypted profile cannot be unlocked: only say Keychain if the key is there. */
export function profileCredentialStoreName(platform: CopyPlatform, keyInKeychain = false): string {
  if (platform === 'windows') return 'Windows credential store'
  return keyInKeychain ? 'Keychain' : 'the Métis profile key file'
}

export function apiKeyStorageCopy(platform: CopyPlatform, hasEncryption: boolean, keyInKeychain = false): string {
  if (!hasEncryption) return 'Stored locally (encryption unavailable).'
  if (platform === 'windows') return 'Stored encrypted on this device.'
  if (keyInKeychain) {
    return 'Stored encrypted on this device; the key is kept in your login Keychain, so other software running as you could still request it.'
  }
  return 'Stored encrypted on this device; the key is kept next to it, so other software running as you could read it.'
}
