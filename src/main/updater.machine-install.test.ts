import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// A per-machine (MSI) install is shipped by IT: the per-user updater must not run from it.
vi.mock('electron')
vi.mock('./win-security', () => ({ readTrustedAdminManaged: vi.fn((): string | null => null) }))
vi.mock('node:fs', () => ({ readFileSync: vi.fn(() => 'provider: github\n') }))

import { app } from 'electron'
import { blockedUpdateChannel, resetUpdateLifecycleForTests, startUpdateDownload } from './updater'

describe('per-machine install and the per-user updater', () => {
  const electronApp = app as unknown as { isPackaged?: boolean }
  const saved = {
    platform: Object.getOwnPropertyDescriptor(process, 'platform') as PropertyDescriptor,
    execPath: Object.getOwnPropertyDescriptor(process, 'execPath') as PropertyDescriptor,
    env: { ...process.env }
  }
  const run = (execPath: string, platform: NodeJS.Platform = 'win32'): void => {
    Object.defineProperty(process, 'platform', { value: platform, configurable: true })
    Object.defineProperty(process, 'execPath', { value: execPath, configurable: true })
  }

  beforeEach(() => {
    resetUpdateLifecycleForTests()
    electronApp.isPackaged = true
    process.env.ProgramFiles = 'C:\\Program Files'
    process.env['ProgramFiles(x86)'] = 'C:\\Program Files (x86)'
    delete process.env.ProgramW6432
    delete process.env.PORTABLE_EXECUTABLE_FILE
  })

  afterEach(() => {
    Object.defineProperty(process, 'platform', saved.platform)
    Object.defineProperty(process, 'execPath', saved.execPath)
    process.env = { ...saved.env }
    delete electronApp.isPackaged
  })

  it('refuses under either Program Files root, whatever the letter case, and says who manages updates', async () => {
    for (const exe of ['C:\\Program Files\\Metis\\Metis.exe', 'c:\\program files (x86)\\Metis\\Metis.exe']) {
      run(exe)
      expect(blockedUpdateChannel()).toBe('policy')
      expect(await startUpdateDownload()).toEqual({
        started: false,
        reason: 'Updates are managed by your organisation.'
      })
    }
  })

  it('leaves a per-user install, a look-alike folder and other systems alone', () => {
    run('C:\\Users\\sample\\AppData\\Local\\Programs\\Metis\\Metis.exe')
    expect(blockedUpdateChannel()).toBeNull()
    run('C:\\Program FilesX\\Metis\\Metis.exe')
    expect(blockedUpdateChannel()).toBeNull()
    run('/Applications/Metis.app/Contents/MacOS/Metis', 'darwin')
    expect(blockedUpdateChannel()).toBeNull()
  })
})
