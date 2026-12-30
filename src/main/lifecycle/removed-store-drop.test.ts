import { chmodSync, existsSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

const blockedRm = vi.hoisted(() => ({ path: '' }))
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    rm: async (target: Parameters<typeof actual.rm>[0], options?: Parameters<typeof actual.rm>[1]) => {
      if (blockedRm.path && resolve(String(target)) === blockedRm.path) {
        throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' })
      }
      return actual.rm(target, options)
    }
  }
})

import { dropRemovedConnectorStores } from './removed-store-drop'

describe('dropRemovedConnectorStores', () => {
  it('deletes leftover store files and leaves every other file', async () => {
    const root = mkdtempSync(join(tmpdir(), 'removed-stores-'))
    writeFileSync(join(root, 'settings.json'), '{"temperature":0.2}')
    writeFileSync(join(root, 'brain-index.json'), '{"keep":true}')
    for (const name of [
      'key-mcp-clickup.bin',
      'key-mcp-clickup-refresh.bin',
      'key-mcp-clickup-client.bin',
      'key-mcp-plane.bin',
      'key-mcp-plane-refresh.bin',
      'key-mcp-plane-client.bin'
    ]) {
      writeFileSync(join(root, name), 'secret')
    }
    writeFileSync(join(root, 'm365-research.json'), '{"connected":true}')
    writeFileSync(join(root, 'm365-research.json.tmp'), '{}')
    writeFileSync(join(root, 'handoff-nonces.json'), '{}')
    writeFileSync(join(root, 'notes.md'), 'keep')
    mkdirSync(join(root, 'routines'))
    mkdirSync(join(root, 'suggestions'))
    writeFileSync(join(root, 'routines', 'part.bin'), 'x')
    writeFileSync(join(root, 'suggestions', 'part.bin'), 'x')
    mkdirSync(join(root, 'routine-notes'))
    writeFileSync(join(root, 'routine-notes', 'keep.txt'), 'keep')
    mkdirSync(join(root, 'dictation-recovery'))
    writeFileSync(join(root, 'dictation-recovery', 'part.bin'), 'x')
    mkdirSync(join(root, 'dictation-insights'))
    writeFileSync(join(root, 'dictation-insights', 'voice-insights.json'), '[]')
    writeFileSync(join(root, 'm365-research.json.bak'), 'keep')
    writeFileSync(join(root, 'routines.json'), 'keep')

    await dropRemovedConnectorStores(root)

    const outside = mkdtempSync(join(tmpdir(), 'removed-stores-outside-'))
    writeFileSync(join(outside, 'keep.txt'), 'keep')
    symlinkSync(outside, join(root, 'routines'))
    await dropRemovedConnectorStores(root)
    await expect(dropRemovedConnectorStores('')).resolves.toBeUndefined()
    await expect(dropRemovedConnectorStores('   ')).resolves.toBeUndefined()
    await expect(dropRemovedConnectorStores('/')).resolves.toBeUndefined()
    await expect(dropRemovedConnectorStores('/./')).resolves.toBeUndefined()
    await expect(dropRemovedConnectorStores('/../')).resolves.toBeUndefined()
    await expect(dropRemovedConnectorStores(null as unknown as string)).resolves.toBeUndefined()

    expect(existsSync(join(root, 'settings.json'))).toBe(true)
    expect(existsSync(join(root, 'brain-index.json'))).toBe(true)
    expect(existsSync(join(root, 'key-mcp-clickup.bin'))).toBe(false)
    expect(existsSync(join(root, 'key-mcp-plane.bin'))).toBe(false)
    expect(existsSync(join(root, 'key-mcp-plane-client.bin'))).toBe(false)
    expect(existsSync(join(root, 'notes.md'))).toBe(true)
    expect(existsSync(join(root, 'routine-notes', 'keep.txt'))).toBe(true)
    expect(existsSync(join(root, 'm365-research.json.bak'))).toBe(true)
    expect(existsSync(join(root, 'routines.json'))).toBe(true)
    expect(existsSync(join(outside, 'keep.txt'))).toBe(true)
    expect(existsSync(join(root, 'm365-research.json'))).toBe(false)
    expect(existsSync(join(root, 'm365-research.json.tmp'))).toBe(false)
    expect(existsSync(join(root, 'handoff-nonces.json'))).toBe(false)
    expect(existsSync(join(root, 'routines'))).toBe(false)
    expect(existsSync(join(root, 'suggestions'))).toBe(false)
    expect(existsSync(join(root, 'dictation-recovery'))).toBe(false)
    expect(existsSync(join(root, 'dictation-insights', 'voice-insights.json'))).toBe(true)
  })

  it('swallows a leftover that cannot be deleted and leaves the rest of the folder', async () => {
    const root = mkdtempSync(join(tmpdir(), 'removed-stores-locked-'))
    const locked = join(root, 'm365-research.json')
    writeFileSync(locked, '{}')
    writeFileSync(join(root, 'settings.json'), '{}')
    if (process.platform === 'win32') blockedRm.path = resolve(locked)
    else chmodSync(root, 0o555)
    try {
      await expect(dropRemovedConnectorStores(root)).resolves.toBeUndefined()
      expect(existsSync(locked)).toBe(true)
      expect(existsSync(join(root, 'settings.json'))).toBe(true)
    } finally {
      blockedRm.path = ''
      if (process.platform !== 'win32') chmodSync(root, 0o755)
    }
  })
})
