import { afterEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setMacKeystoreReleaseMarker } from './lib/mac-keystore-release.mjs'

describe('packaged macOS keystore marker', () => {
  const resources = mkdtempSync(join(tmpdir(), 'metis-mac-keystore-marker-'))
  const marker = join(resources, 'mac-keychain-release-v1')
  afterEach(() => rmSync(marker, { force: true }))

  it('places the marker only in a non-ad-hoc macOS package with a signing input', () => {
    setMacKeystoreReleaseMarker(resources, 'darwin', { CSC_LINK: 'fixture-certificate' })
    expect(readFileSync(marker, 'utf8')).toBe('v1\n')

    setMacKeystoreReleaseMarker(resources, 'darwin', { CSC_LINK: 'fixture-certificate', ASKTOTO_ADHOC_SIGN: '1' })
    expect(existsSync(marker)).toBe(false)
    setMacKeystoreReleaseMarker(resources, 'darwin', {})
    expect(existsSync(marker)).toBe(false)
    setMacKeystoreReleaseMarker(resources, 'win32', { CSC_LINK: 'fixture-certificate' })
    expect(existsSync(marker)).toBe(false)
  })
})
