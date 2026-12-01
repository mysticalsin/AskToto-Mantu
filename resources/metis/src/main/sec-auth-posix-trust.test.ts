import { chmodSync, lstatSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  isAdminManagedTrusted,
  posixAdminFileTrusted,
  readTrustedAdminManaged,
  readTrustedAdminManagedBytes
} from './win-security'

const REAL_PLATFORM = process.platform

function setPlatform(platform: NodeJS.Platform): void {
  Object.defineProperty(process, 'platform', { value: platform, configurable: true })
}

describe('SEC-05 machine policy trust on macOS and Linux', () => {
  let dir = ''

  afterEach(() => {
    setPlatform(REAL_PLATFORM)
    if (dir) rmSync(dir, { recursive: true, force: true })
  })

  function fresh(name: string): string {
    dir = mkdtempSync(join(tmpdir(), 'asktoto-sec-posix-'))
    return join(dir, name)
  }

  it.each(['darwin', 'linux'] as const)('rejects a group-writable policy file on %s', (platform) => {
    setPlatform(platform)
    const file = fresh('managed-config.json')
    writeFileSync(file, JSON.stringify({ allowNoSso: true, azure: { clientId: 'attacker-client' } }))
    chmodSync(file, 0o664)
    expect(isAdminManagedTrusted(file)).toBe(false)
    expect(readTrustedAdminManaged(file)).toBeNull()
  })

  it.each(['darwin', 'linux'] as const)('rejects a world-writable policy file on %s', (platform) => {
    setPlatform(platform)
    const file = fresh('managed-config.json')
    writeFileSync(file, '{"allowNoSso":true}')
    chmodSync(file, 0o666)
    expect(isAdminManagedTrusted(file)).toBe(false)
    expect(readTrustedAdminManaged(file)).toBeNull()
  })

  it('rejects a symlink instead of trusting its target', () => {
    setPlatform('darwin')
    const file = fresh('managed-config.json')
    writeFileSync(file, '{"requireAuth":true}')
    chmodSync(file, 0o644)
    const link = join(dir, 'link.json')
    symlinkSync(file, link)
    expect(isAdminManagedTrusted(link)).toBe(false)
    expect(readTrustedAdminManaged(link)).toBeNull()
  })

  it('rejects a directory and a user-owned mode 0644 file', () => {
    setPlatform('darwin')
    const file = fresh('managed-config.json')
    writeFileSync(file, '{"requireAuth":true}', { mode: 0o644 })
    expect(isAdminManagedTrusted(dir)).toBe(false)
    expect(readTrustedAdminManaged(dir)).toBeNull()
    if (lstatSync(file).uid !== 0) {
      expect(isAdminManagedTrusted(file)).toBe(false)
      expect(readTrustedAdminManaged(file)).toBeNull()
    }
  })

  it('accepts only a root-owned regular file that is not group- or world-writable', () => {
    const root = { uid: 0, mode: 0o100644, isFile: () => true, isSymbolicLink: () => false }
    expect(posixAdminFileTrusted(root)).toBe(true)
    expect(posixAdminFileTrusted({ ...root, uid: 501 })).toBe(false)
    expect(posixAdminFileTrusted({ ...root, mode: 0o100666 })).toBe(false)
    expect(posixAdminFileTrusted({ ...root, mode: 0o100664 })).toBe(false)
    expect(posixAdminFileTrusted({ ...root, mode: 0o100622 })).toBe(false)
    expect(posixAdminFileTrusted({ ...root, isSymbolicLink: () => true })).toBe(false)
    expect(posixAdminFileTrusted({ ...root, isFile: () => false })).toBe(false)
  })

  it('does not return bytes from a world-writable policy file', async () => {
    setPlatform('linux')
    const file = fresh('managed-config.json')
    const body = Buffer.from([0x7b, 0xff, 0x7d])
    writeFileSync(file, body)
    chmodSync(file, 0o666)
    await expect(readTrustedAdminManagedBytes(file)).resolves.toBeNull()
  })
})
