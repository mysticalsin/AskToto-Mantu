import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** Add the OS-keystore opt-in BEFORE the app bundle is signed, never after its seal is created. */
export function setMacKeystoreReleaseMarker(resourcesDir, platform, env) {
  const marker = join(resourcesDir, 'mac-keychain-release-v1')
  const signed = (platform === 'darwin' || platform.startsWith('mas')) &&
    Boolean(env.CSC_LINK?.trim()) && env.ASKTOTO_ADHOC_SIGN !== '1'
  if (signed) writeFileSync(marker, 'v1\n', { mode: 0o444 })
  else rmSync(marker, { force: true })
}
