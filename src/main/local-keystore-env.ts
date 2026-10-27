/**
 * SEC-212 W3: ASKTOTO_LOCAL_KEYSTORE (and the Keychain-mode marker derived from it) weakens key storage, so a
 * shipped build must never honour a value that merely sits in the user's environment (`setx`, `launchctl setenv`):
 * on Windows it would make a new profile's master key a raw 32-byte file instead of a DPAPI-wrapped one, and on
 * macOS a preset value skips the Keychain master-key mode.
 *
 * Called once, first thing, from index.ts before the darwin default is applied. A packaged non-QA build drops the
 * planted values; index.ts then sets its own darwin default. QA identity builds (sandbox acceptance) and
 * unpackaged runs keep the explicit override. This module imports nothing from Electron so it is unit-testable.
 */
export function stripPlantedLocalKeystoreEnv(opts: {
  packaged: boolean
  qaIdentity: boolean
  env?: NodeJS.ProcessEnv
}): boolean {
  if (!opts.packaged || opts.qaIdentity) return false
  const env = opts.env ?? process.env
  const planted = env.ASKTOTO_LOCAL_KEYSTORE !== undefined || env.ASKTOTO_MAC_KEYCHAIN_KEY !== undefined
  delete env.ASKTOTO_LOCAL_KEYSTORE
  delete env.ASKTOTO_MAC_KEYCHAIN_KEY
  return planted
}
