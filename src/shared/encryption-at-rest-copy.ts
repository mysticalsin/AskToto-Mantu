/**
 * Honest wording for encryption at rest. On macOS Métis forces the local keystore (main/index.ts sets
 * ASKTOTO_LOCAL_KEYSTORE), so the AES key sits in userData/secret-key.bin next to the data, mode 0600, and is
 * readable by any process running as the user. It must never be described as Keychain- or OS-protected.
 * Windows wraps its key with DPAPI via safeStorage, so its wording stays as it was.
 */
export type CopyPlatform = 'mac' | 'windows'

export function encryptionAtRestCopy(platform: CopyPlatform): string {
  const tail =
    "Métis's own History, search, and follow-up drafting still work normally; only a separate tool reading the raw files directly (outside Métis) would be blocked."
  if (platform === 'windows') {
    return `Locks saved transcripts/notes with the Windows credential store so they're unreadable on disk. On by default. ${tail}`
  }
  return `Encrypts saved transcripts/notes so a copy of your meeting files is unreadable on its own. On by default. On this Mac the key is stored next to the data in Métis's app folder and can be read by any app or process running as you, so this protects against copies of your meeting files, not against other software on this Mac. ${tail}`
}

export function apiKeyStorageCopy(platform: CopyPlatform, hasEncryption: boolean): string {
  if (!hasEncryption) return 'Stored locally (encryption unavailable).'
  if (platform === 'windows') return 'Stored encrypted on this device.'
  return 'Stored encrypted on this device; the key is kept next to it, so other software running as you could read it.'
}
