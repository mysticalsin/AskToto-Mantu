import { describe, expect, it } from 'vitest'
import { stripPlantedLocalKeystoreEnv } from './local-keystore-env'

/**
 * SEC-212 W3 — a planted ASKTOTO_LOCAL_KEYSTORE (setx / launchctl setenv) must not downgrade key storage in a
 * shipped build. Packaged non-QA builds drop it (and the Keychain-mode marker) before anything reads it;
 * index.ts then re-applies its own darwin default. QA identity builds and dev runs keep the override.
 * The import-order pin (strip runs before the darwin default) lives in windows-keystore-dpapi.test.ts.
 */
describe('stripPlantedLocalKeystoreEnv', () => {
  it('drops a planted variable in a packaged, non-QA build (Windows: DPAPI wrap stays possible)', () => {
    const env: NodeJS.ProcessEnv = { ASKTOTO_LOCAL_KEYSTORE: '1', ASKTOTO_MAC_KEYCHAIN_KEY: '1' }
    expect(stripPlantedLocalKeystoreEnv({ packaged: true, qaIdentity: false, env })).toBe(true)
    expect(env.ASKTOTO_LOCAL_KEYSTORE).toBeUndefined()
    expect(env.ASKTOTO_MAC_KEYCHAIN_KEY).toBeUndefined()
  })

  it('keeps the explicit override for a QA identity build', () => {
    const env: NodeJS.ProcessEnv = { ASKTOTO_LOCAL_KEYSTORE: '1' }
    expect(stripPlantedLocalKeystoreEnv({ packaged: true, qaIdentity: true, env })).toBe(false)
    expect(env.ASKTOTO_LOCAL_KEYSTORE).toBe('1')
  })

  it('keeps the override for an unpackaged (dev / test) run', () => {
    const env: NodeJS.ProcessEnv = { ASKTOTO_LOCAL_KEYSTORE: '1' }
    expect(stripPlantedLocalKeystoreEnv({ packaged: false, qaIdentity: false, env })).toBe(false)
    expect(env.ASKTOTO_LOCAL_KEYSTORE).toBe('1')
  })

  it('is a no-op when nothing is planted', () => {
    const env: NodeJS.ProcessEnv = {}
    expect(stripPlantedLocalKeystoreEnv({ packaged: true, qaIdentity: false, env })).toBe(false)
    expect(env).toEqual({})
  })
})
