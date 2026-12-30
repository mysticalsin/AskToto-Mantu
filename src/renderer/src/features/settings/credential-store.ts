import { apiKeyStorageCopy } from '@shared/encryption-at-rest-copy'
import { isWindows } from '../../lib/keys'

// Name the OS credential facility the way the user's own OS names it — "Keychain" is macOS-only, and
// telling a Windows user to "restore Keychain access" names something their machine does not have. Two
// constants, not one, because these are genuinely different facilities on Windows: the Dust CLI session
// is read out of Credential Manager (dust-secret-store.ts CredReadW), while the encrypted profile's key
// is wrapped by DPAPI via safeStorage. On a Mac the profile key is in the login Keychain (or, when that is
// unavailable, in secret-key.bin). The wording matches main's KeychainKeyRecoveryError.
export const DUST_CREDENTIAL_STORE = isWindows ? 'Windows Credential Manager' : 'Keychain'
export const PROFILE_CREDENTIAL_STORE = isWindows ? 'Windows credential store' : 'Keychain'

export function apiKeyStorageNote(hasEncryption: boolean, keyInKeychain = false): string {
  return apiKeyStorageCopy(isWindows ? 'windows' : 'mac', hasEncryption, keyInKeychain)
}

/** Under the API-key title: names the providers of main's AUTO_PROBE_PROVIDERS. The other-software sentence stays behind Learn more. */
export const API_KEY_STORAGE_SHORT =
  'Stored encrypted on this device and sent only to its provider. ' +
  'If a key does not show whose it is, Métis tries it with OpenAI, DeepSeek and Mistral.'

export function apiKeyAreaCopy(note: string, hasEncryption: boolean): { short: string; detail: string | null } {
  const text = note.trim()
  if (!hasEncryption) return { short: text, detail: null }
  const detail = /other software running as you/i.test(text) ? text : null
  return { short: API_KEY_STORAGE_SHORT, detail }
}

export function isProfileUnlockError(message: string): boolean {
  return /keychain|encrypted profile|secret.?key/i.test(message)
}
