import {
  apiKeyStorageCopy,
  dustCredentialStoreName,
  profileCredentialStoreName,
  settingsCopyPlatform
} from '@shared/encryption-at-rest-copy'

// Name the secret store this computer actually has. Windows uses Credential Manager for the Dust CLI
// session and the Windows credential store for the profile key. A Mac uses the login Keychain. Linux
// uses the system keyring. "Keychain" is macOS-only.
const platform = settingsCopyPlatform()
export const DUST_CREDENTIAL_STORE = dustCredentialStoreName(platform)
export const PROFILE_CREDENTIAL_STORE = profileCredentialStoreName(platform)

export function apiKeyStorageNote(hasEncryption: boolean, keyInKeychain = false): string {
  return apiKeyStorageCopy(platform, hasEncryption, keyInKeychain)
}

export function isProfileUnlockError(message: string): boolean {
  return /keychain|encrypted profile|secret.?key/i.test(message)
}
