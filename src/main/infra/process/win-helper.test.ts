import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  app: { isPackaged: false },
  existsSync: vi.fn((_path: string): boolean => true),
  warn: vi.fn()
}))
vi.mock('node:fs', () => ({ existsSync: state.existsSync }))
vi.mock('electron', () => ({ app: state.app }))
vi.mock('../../logger', () => ({ mainLog: { warn: state.warn } }))
vi.mock('../../mac-helper', () => ({ findRepoRoot: () => join('repo', 'root') }))

const realPlatform = process.platform
const realResourcesPath = process.resourcesPath
const set = (key: 'platform' | 'resourcesPath', value: unknown): void =>
  void Object.defineProperty(process, key, { value, configurable: true })

/** A fresh module each time: what was refused is kept for the whole run. */
async function load() {
  const quarantine = await import('../../update/helper-quarantine')
  return { ...(await import('./win-helper')), ...quarantine }
}

const EXE = join('win-helper', 'metis-win-helper.exe')

describe('win-helper', () => {
  beforeEach(() => {
    vi.resetModules()
    state.app.isPackaged = false
    state.existsSync.mockReset()
    state.existsSync.mockReturnValue(true)
    state.warn.mockReset()
    set('platform', 'win32')
    set('resourcesPath', join('installed', 'resources'))
  })

  afterEach(() => {
    set('platform', realPlatform)
    set('resourcesPath', realResourcesPath)
  })

  it('is null off Windows without looking for a file', async () => {
    const { winHelperSpec } = await load()
    for (const platform of ['darwin', 'linux']) {
      set('platform', platform)
      expect(winHelperSpec('battery')).toBeNull()
    }
    expect(state.existsSync).not.toHaveBeenCalled()
  })

  it('takes the program from the package, with the job as its first word', async () => {
    state.app.isPackaged = true
    const { winHelperSpec } = await load()
    expect(winHelperSpec('watch-modifiers', ['40', '7'])).toEqual({
      command: join('installed', 'resources', EXE),
      args: ['watch-modifiers', '40', '7']
    })
  })

  it('takes the program from the checkout when the app is not packaged', async () => {
    const { winHelperSpec } = await load()
    expect(winHelperSpec('process-links')).toEqual({
      command: join('repo', 'root', 'resources', EXE),
      args: ['process-links']
    })
  })

  it('is null when the program is not there, is held back after an update, or cannot be looked for', async () => {
    const { winHelperSpec, setHelperTrust } = await load()
    state.existsSync.mockReturnValue(false)
    expect(winHelperSpec('battery')).toBeNull()
    state.existsSync.mockReturnValue(true)
    setHelperTrust('pending')
    expect(winHelperSpec('battery')).toBeNull()
    setHelperTrust('trusted')
    state.existsSync.mockImplementation(() => {
      throw new Error('denied')
    })
    expect(winHelperSpec('battery')).toBeNull()
  })

  it('refuses one job for the rest of the run, leaves the others, and logs one line', async () => {
    const { winHelperSpec, refuseWinHelper } = await load()
    refuseWinHelper('battery', 'ENOENT')
    refuseWinHelper('battery', 'ENOENT')
    expect(winHelperSpec('battery')).toBeNull()
    expect(winHelperSpec('process-links')).not.toBeNull()
    expect(state.warn).toHaveBeenCalledTimes(1)
    expect(state.warn.mock.calls[0][0]).toContain('battery')
    expect(state.warn.mock.calls[0][0]).toContain('ENOENT')
  })

  it('asks the disk for the program only once in the running app', async () => {
    const { winHelperSpec } = await load()
    const { answerFromMemory } = await import('../storage/known-files')
    answerFromMemory()
    expect(winHelperSpec('battery')).not.toBeNull()
    expect(winHelperSpec('process-links')).not.toBeNull()
    expect(state.existsSync).toHaveBeenCalledTimes(1)
  })
})
