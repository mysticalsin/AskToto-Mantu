import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { loadOcrNative } from './ocr-native'
import { ocrAddonFileName, selectOcrEngine } from '../../../shared/ocr-engine'

function dirWith(name: string, bytes: Buffer): string {
  const root = mkdtempSync(join(tmpdir(), 'ocr-load-'))
  writeFileSync(join(root, name), bytes)
  return root
}

describe('loadOcrNative platform file', () => {
  it('asks only for the addon of the requested platform and arch', () => {
    const root = dirWith(ocrAddonFileName('darwin', 'arm64'), Buffer.alloc(16))
    try {
      expect(loadOcrNative([root], 'darwin', 'x64')).toBeNull()
      expect(loadOcrNative([root], 'win32', 'x64')).toBeNull()
      expect(loadOcrNative([root], 'linux', 'x64')).toBeNull()
      expect(loadOcrNative([root], 'darwin', 'arm')).toBeNull()
      expect(selectOcrEngine('darwin', 'x64', { bytes: null, symlink: false, built: false }).engine).toBe('system')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('does not load an empty addon or a symlink for the requested target', () => {
    const root = mkdtempSync(join(tmpdir(), 'ocr-load-'))
    const name = ocrAddonFileName('win32', 'x64')
    writeFileSync(join(root, name), Buffer.alloc(0))
    const linkRoot = mkdtempSync(join(tmpdir(), 'ocr-link-'))
    const real = join(root, 'other.node')
    writeFileSync(real, Buffer.from('not-a-node-addon'))
    symlinkSync(real, join(linkRoot, name))
    try {
      expect(loadOcrNative([root], 'win32', 'x64')).toBeNull()
      expect(loadOcrNative([linkRoot], 'win32', 'x64')).toBeNull()
      expect(loadOcrNative([root, linkRoot], 'darwin', 'x64')).toBeNull()
    } finally {
      rmSync(root, { recursive: true, force: true })
      rmSync(linkRoot, { recursive: true, force: true })
    }
  })

  it('returns null for an empty root list, a blank root, and a missing directory', () => {
    expect(loadOcrNative([], 'darwin', 'arm64')).toBeNull()
    expect(loadOcrNative([''], 'darwin', 'x64')).toBeNull()
    expect(loadOcrNative([join(tmpdir(), 'ocr-missing-dir')], 'win32', 'x64')).toBeNull()
  })
})
