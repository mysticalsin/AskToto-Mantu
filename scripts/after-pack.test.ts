import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

const childProcess = vi.hoisted(() => ({ execFileSync: vi.fn() }))
vi.mock('node:child_process', () => childProcess)

import afterPack from './after-pack.mjs'

describe('afterPack Windows runtime verification', () => {
  const temporaryDirectories: string[] = []

  afterEach(() => {
    childProcess.execFileSync.mockReset()
    vi.unstubAllEnvs()
    for (const directory of temporaryDirectories.splice(0)) {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('forwards the configured executable name to the packaged runtime verifier', async () => {
    const appOutDir = mkdtempSync(join(tmpdir(), 'metis-after-pack-'))
    temporaryDirectories.push(appOutDir)
    const resources = join(appOutDir, 'resources')
    mkdirSync(join(resources, 'ffmpeg', 'win32-x64'), { recursive: true })
    mkdirSync(join(resources, 'app.asar.unpacked', 'node_modules'), { recursive: true })
    writeFileSync(join(resources, 'ffmpeg', 'win32-x64', 'ffmpeg.exe'), 'test')

    await afterPack({
      arch: 1,
      electronPlatformName: 'win32',
      appOutDir,
      packager: { appInfo: { productFilename: 'Metis-Windows-Cahe' } }
    })

    expect(childProcess.execFileSync).toHaveBeenCalledWith(
      process.execPath,
      [
        expect.stringMatching(/check-packaged-runtime\.mjs$/),
        'win',
        resources,
        '--executable=Metis-Windows-Cahe.exe',
        '--post-sign'
      ],
      expect.objectContaining({ stdio: 'inherit' })
    )
  })

  it('removes a staged app directory when runtime verification fails', async () => {
    const appOutDir = mkdtempSync(join(tmpdir(), 'metis-after-pack-failure-'))
    temporaryDirectories.push(appOutDir)
    const resources = join(appOutDir, 'resources')
    mkdirSync(join(resources, 'ffmpeg', 'win32-x64'), { recursive: true })
    mkdirSync(join(resources, 'app.asar.unpacked', 'node_modules'), { recursive: true })
    writeFileSync(join(resources, 'ffmpeg', 'win32-x64', 'ffmpeg.exe'), 'test')
    childProcess.execFileSync.mockImplementation(() => {
      throw new Error('runtime payload mismatch')
    })

    await expect(
      afterPack({
        arch: 1,
        electronPlatformName: 'win32',
        appOutDir,
        packager: { appInfo: { productFilename: 'Metis' } }
      })
    ).rejects.toThrow('runtime payload mismatch')

    expect(existsSync(appOutDir)).toBe(false)
  })

  it('seals a Keychain opt-in marker into the Mac app only when Developer ID signing is configured', async () => {
    const appOutDir = mkdtempSync(join(tmpdir(), 'metis-after-pack-mac-'))
    temporaryDirectories.push(appOutDir)
    const resources = join(appOutDir, 'Metis.app', 'Contents', 'Resources')
    mkdirSync(join(resources, 'ffmpeg', 'darwin-arm64'), { recursive: true })
    writeFileSync(join(resources, 'ffmpeg', 'darwin-arm64', 'ffmpeg'), 'test')
    vi.stubEnv('CSC_LINK', 'fixture-certificate')

    await afterPack({
      arch: 3,
      electronPlatformName: 'darwin',
      appOutDir,
      packager: { appInfo: { productFilename: 'Metis' } }
    })
    expect(readFileSync(join(resources, 'mac-keychain-release-v1'), 'utf8')).toBe('v1\n')
  })
})
