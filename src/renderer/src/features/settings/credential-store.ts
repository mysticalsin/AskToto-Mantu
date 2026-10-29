import { apiKeyStorageCopy, profileCredentialStoreName } from '@shared/encryption-at-rest-copy'
import { isWindows } from '../../lib/keys'

// Name the OS credential facility the way the user's own OS names it — "Keychain" is macOS-only, and
// telling a Windows user to "restore Keychain access" names something their machine does not have. Two
// constants, not one, because these are genuinely different facilities on Windows: the Dust CLI session
// is read out of Credential Manager (dust-secret-store.ts CredReadW), while the encrypted profile's key
// is wrapped by DPAPI via safeStorage. On a Mac the profile key is in the login Keychain (or, when that is
// unavailable, in secret-key.bin). The wording matches main's KeychainKeyRecoveryError.
export const DUST_CREDENTIAL_STORE = isWindows ? 'Windows Credential Manager' : 'Keychain'
export function profileCredentialStore(settings: { masterKeyInKeychain?: boolean }): string {
  return profileCredentialStoreName(isWindows ? 'windows' : 'mac', settings.masterKeyInKeychain === true)
}

export function apiKeyStorageNote(hasEncryption: boolean, keyInKeychain = false): string {
  return apiKeyStorageCopy(isWindows ? 'windows' : 'mac', hasEncryption, keyInKeychain)
}

export function isProfileUnlockError(message: string): boolean {
  return /keychain|encrypted profile|secret.?key/i.test(message)
}
