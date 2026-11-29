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
export type CopyPlatform = 'mac' | 'windows' | 'linux'

/** The OS this settings screen is running on. Anything that is not macOS or Windows is Linux. */
export function settingsCopyPlatform(platform = typeof navigator === 'undefined' ? '' : navigator.platform): CopyPlatform {
  const name = platform.toLowerCase()
  if (name.includes('win')) return 'windows'
  if (name.includes('mac')) return 'mac'
  return 'linux'
}

const SAVED_TRANSCRIPTS = 'Encrypts your saved transcripts and notes. '

export function encryptionAtRestCopy(
  platform: CopyPlatform,
  keyInKeychain = false,
  noAudio: boolean | null = false
): string {
  if (noAudio == null) return 'Checking whether a microphone or speaker is connected.'
  if (noAudio) return encryptionAtRestWithoutMeetings(platform, keyInKeychain)
  return encryptionAtRestBody(platform, keyInKeychain)
}

/** The key's location when this computer has no meeting to protect. Does not say those files already exist. */
function encryptionAtRestWithoutMeetings(platform: CopyPlatform, keyInKeychain: boolean): string {
  if (platform === 'windows') {
    return 'The key is in the Windows credential store. Copying the meetings folder does not copy the key.'
  }
  if (platform === 'linux') {
    return "The key stays in Métis's data on this computer, not in the meetings folder, and any app running as you can read it. Copying the meetings folder does not copy the key."
  }
  if (keyInKeychain) {
    return "The key is in your login Keychain, so a copy of the Métis folder cannot be decrypted. Other apps running as you could still ask the Keychain for it."
  }
  return 'The key is stored on this Mac, and any app running as you can read it. Copying the meetings folder does not copy the key.'
}

function encryptionAtRestBody(platform: CopyPlatform, keyInKeychain: boolean): string {
  if (platform === 'windows') {
    return "Encrypts your saved transcripts and notes with the Windows credential store, so copies of your files can't be read."
  }
  if (platform === 'linux') {
    return `${SAVED_TRANSCRIPTS}The key stays in Métis's data on this computer, not in the meetings folder, and any app running as you can read it, so this protects against copies of your meeting files, not against other software on this computer.`
  }
  if (keyInKeychain) {
    return `${SAVED_TRANSCRIPTS}The key is in your login Keychain, so copies of the Métis folder (backups, sync) can't be decrypted. Other apps running as you could still ask the Keychain for it.`
  }
  return `${SAVED_TRANSCRIPTS}The key is stored next to them on this Mac, and any app running as you can read it, so this protects against copies of your meeting files, not against other software on this Mac.`
}

export function apiKeyStorageCopy(platform: CopyPlatform, hasEncryption: boolean, keyInKeychain = false): string {
  if (!hasEncryption) return 'Stored locally (encryption unavailable).'
  if (platform === 'windows') return 'Stored encrypted on this device.'
  if (platform === 'mac' && keyInKeychain) {
    return 'Stored encrypted on this device; the key is kept in your login Keychain, so other software running as you could still request it.'
  }
  return 'Stored encrypted on this device; the key is kept next to it, so other software running as you could read it.'
}

/** The secret store this computer actually uses. Linux uses the system keyring, not a Mac Keychain. */
export function dustCredentialStoreName(platform: CopyPlatform): string {
  if (platform === 'windows') return 'Windows Credential Manager'
  if (platform === 'linux') return 'the system keyring'
  return 'Keychain'
}

export function profileCredentialStoreName(platform: CopyPlatform): string {
  if (platform === 'windows') return 'Windows credential store'
  if (platform === 'linux') return 'the system keyring'
  return 'Keychain'
}
