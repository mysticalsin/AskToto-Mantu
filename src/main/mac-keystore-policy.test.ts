import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { shouldForceLocalMacKeystore } from './mac-keystore-policy'

describe('macOS release keystore selection', () => {
  const resources = mkdtempSync(join(tmpdir(), 'metis-mac-keystore-policy-'))
  afterEach(() => rmSync(join(resources, 'mac-keychain-release-v1'), { force: true }))

  it('keeps unpackaged and ad-hoc builds prompt-free', () => {
    expect(shouldForceLocalMacKeystore(false, resources)).toBe(true)
    expect(shouldForceLocalMacKeystore(true, resources)).toBe(true)
  })

  it('uses the OS credential store only when the signed-release marker is sealed into the app', () => {
    writeFileSync(join(resources, 'mac-keychain-release-v1'), 'v1\n')
    expect(shouldForceLocalMacKeystore(true, resources)).toBe(false)
    expect(shouldForceLocalMacKeystore(false, resources)).toBe(true)
  })

  it('does not opt an incomplete marker into Keychain during startup', () => {
    writeFileSync(join(resources, 'mac-keychain-release-v1'), '')
    expect(shouldForceLocalMacKeystore(true, resources)).toBe(true)
  })
})
