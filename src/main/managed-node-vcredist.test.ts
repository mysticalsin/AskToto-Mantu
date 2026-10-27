import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

vi.mock('electron')

import { app } from 'electron'
import { vcredistExePath } from './managed-node'

const scratch: string[] = []
const resourcesDescriptor = Object.getOwnPropertyDescriptor(process, 'resourcesPath')

afterEach(() => {
  if (resourcesDescriptor) Object.defineProperty(process, 'resourcesPath', resourcesDescriptor)
  else Reflect.deleteProperty(process, 'resourcesPath')
  vi.restoreAllMocks()
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('NEW-9: vc_redist is only ever run from the signed install bundle', () => {
  it('ignores a vc_redist dropped into the user-writable userData folder', () => {
    const root = mkdtempSync(join(tmpdir(), 'metis-vcredist-'))
    scratch.push(root)
    const userData = join(root, 'userData')
    mkdirSync(join(userData, 'vcredist'), { recursive: true })
    writeFileSync(join(userData, 'vcredist', 'vc_redist.x64.exe'), 'not-the-real-installer')
    vi.mocked(app.getPath).mockImplementation((name: string) => (name === 'userData' ? userData : root))
    Object.defineProperty(process, 'resourcesPath', { value: join(root, 'no-resources'), configurable: true })
    expect(vcredistExePath()).toBeNull()
  })

  it('still returns the copy shipped in the app resources', () => {
    const root = mkdtempSync(join(tmpdir(), 'metis-vcredist-'))
    scratch.push(root)
    const resources = join(root, 'resources')
    mkdirSync(join(resources, 'vcredist'), { recursive: true })
    const exe = join(resources, 'vcredist', 'vc_redist.x64.exe')
    writeFileSync(exe, 'bundled')
    Object.defineProperty(process, 'resourcesPath', { value: resources, configurable: true })
    expect(vcredistExePath()).toBe(exe)
  })
})
