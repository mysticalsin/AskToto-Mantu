import { chmodSync, existsSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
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
  })

  it('swallows a leftover that cannot be deleted and leaves the rest of the folder', async () => {
    const root = mkdtempSync(join(tmpdir(), 'removed-stores-locked-'))
    writeFileSync(join(root, 'm365-research.json'), '{}')
    writeFileSync(join(root, 'settings.json'), '{}')
    chmodSync(root, 0o555)
    try {
      await expect(dropRemovedConnectorStores(root)).resolves.toBeUndefined()
      expect(existsSync(join(root, 'm365-research.json'))).toBe(true)
      expect(existsSync(join(root, 'settings.json'))).toBe(true)
    } finally {
      chmodSync(root, 0o755)
    }
  })
})
