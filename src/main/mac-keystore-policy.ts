import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/** Sealed into Developer ID packages before signing; absent from ad-hoc QA packages. */
const RELEASE_MARKER = 'mac-keychain-release-v1'

export function shouldForceLocalMacKeystore(packaged: boolean, resourcesPath: string): boolean {
  if (!packaged) return true
  try {
    return readFileSync(join(resourcesPath, RELEASE_MARKER), 'utf8') !== 'v1\n'
  } catch {
    return true
  }
}
