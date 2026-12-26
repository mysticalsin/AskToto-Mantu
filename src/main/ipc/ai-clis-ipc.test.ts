import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  handlers: new Map<string, (e: unknown) => unknown>(),
  authed: true,
  clearBinCache: vi.fn(),
  detect: vi.fn(async () => [{ key: 'claude-cli' }]),
  connect: vi.fn(async () => ({ found: [{ key: 'claude-cli' }], selected: 'claude-cli' }))
}))
vi.mock('electron', () => ({ ipcMain: { handle: (c: string, fn: (e: unknown) => unknown) => h.handlers.set(c, fn) } }))
vi.mock('../auth', () => ({ requireAuth: () => h.authed }))
vi.mock('../cli', () => ({
  checkCliSession: vi.fn(),
  clearBinCache: h.clearBinCache,
  resolveBin: vi.fn(),
  resolveSpawnTarget: vi.fn()
}))
vi.mock('../ai-cli-detect', () => ({ detectAiClis: h.detect, connectAiClis: h.connect }))
vi.mock('../dust-secret-store', () => ({ dustCliSignedIn: vi.fn(async () => false) }))
vi.mock('../secrets', () => ({ localKeystoreExplicitlyForced: () => false }))
vi.mock('../store', () => ({ getAllowedProviders: () => null, getSettings: () => ({}), setSettings: vi.fn() }))

import { registerAiClisIpc } from './ai-clis-ipc'

describe('aiClis IPC trust gate', () => {
  const assertMainWindow = vi.fn()
  beforeEach(() => {
    h.handlers.clear()
    h.clearBinCache.mockClear()
    h.detect.mockClear()
    h.connect.mockClear()
    assertMainWindow.mockClear()
    h.authed = true
    registerAiClisIpc(assertMainWindow)
  })

  it('a signed-out seat spawns nothing and writes nothing', async () => {
    h.authed = false
    expect(await h.handlers.get('aiClis:detect')!({})).toEqual([])
    expect(await h.handlers.get('aiClis:connect')!({})).toEqual({ found: [], selected: null })
    expect(h.detect).not.toHaveBeenCalled()
    expect(h.connect).not.toHaveBeenCalled()
    expect(assertMainWindow).toHaveBeenCalledTimes(2)
  })

  it('a signed-in seat clears cached binary paths, detects, and connects', async () => {
    expect(await h.handlers.get('aiClis:detect')!({})).toHaveLength(1)
    expect(((await h.handlers.get('aiClis:connect')!({})) as { selected: string }).selected).toBe('claude-cli')
    expect(h.clearBinCache).toHaveBeenCalledTimes(2)
  })

  it('checks the sender before anything else', async () => {
    assertMainWindow.mockImplementation(() => {
      throw new Error('IPC denied')
    })
    await expect(h.handlers.get('aiClis:detect')!({})).rejects.toThrow('IPC denied')
    expect(h.detect).not.toHaveBeenCalled()
  })
})
