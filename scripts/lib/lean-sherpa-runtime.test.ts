import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  KNOWN_SHERPA_PLATFORM_PACKAGES,
  LEAN_SHERPA_GENERIC_FILES,
  assertLeanSherpaRuntime,
  leanSherpaForeignExcludes,
  leanSherpaNativeFiles,
  leanSherpaPlatformPackage,
  leanSherpaTarget
} from './lean-sherpa-runtime.mjs'

let modules: string

function populate(platform: string, arch: string): void {
  const generic = join(modules, 'sherpa-onnx-node')
  mkdirSync(generic, { recursive: true })
  for (const name of LEAN_SHERPA_GENERIC_FILES) writeFileSync(join(generic, name), 'x')
  const native = join(modules, leanSherpaPlatformPackage(platform, arch))
  mkdirSync(native, { recursive: true })
  for (const name of ['index.js', 'package.json', ...leanSherpaNativeFiles(platform)])
    writeFileSync(join(native, name), 'x')
}

beforeEach(() => {
  modules = mkdtempSync(join(tmpdir(), 'metis-lean-sherpa-'))
})
afterEach(() => {
  rmSync(modules, { recursive: true, force: true })
})

describe('lean sherpa runtime contract', () => {
  it('names lean targets only for mac arm64/x64 and win x64', () => {
    expect(leanSherpaTarget('darwin', 'arm64')).not.toBeNull()
    expect(leanSherpaTarget('darwin', 'x64')).not.toBeNull()
    expect(leanSherpaTarget('win32', 'x64')).not.toBeNull()
    expect(leanSherpaTarget('darwin', 'universal')).toBeNull()
    expect(leanSherpaTarget('win32', 'arm64')).toBeNull()
    expect(() => leanSherpaPlatformPackage('linux', 'x64')).toThrow(/No lean sherpa runtime/)
  })

  it('excludes every foreign platform package and none of its own', () => {
    for (const [platform, arch] of [
      ['darwin', 'arm64'],
      ['darwin', 'x64'],
      ['win32', 'x64']
    ] as const) {
      const own = leanSherpaPlatformPackage(platform, arch)
      expect(KNOWN_SHERPA_PLATFORM_PACKAGES).toContain(own)
      const excludes = leanSherpaForeignExcludes(platform, arch)
      expect(excludes).toHaveLength(KNOWN_SHERPA_PLATFORM_PACKAGES.length - 1)
      expect(excludes.some((entry) => entry.includes(`${own}{`))).toBe(false)
    }
  })

  it.each([
    ['darwin', 'arm64'],
    ['darwin', 'x64'],
    ['win32', 'x64']
  ] as const)('accepts the exact reviewed file list for %s %s', (platform, arch) => {
    populate(platform, arch)
    expect(() => assertLeanSherpaRuntime(modules, platform, arch)).not.toThrow()
  })

  it('rejects a missing runtime', () => {
    expect(() => assertLeanSherpaRuntime(modules, 'darwin', 'arm64')).toThrow(/missing the sherpa-onnx-node runtime/)
  })

  it('rejects a foreign-arch sherpa package, an extra file, a missing file and a symlink', () => {
    populate('darwin', 'arm64')
    mkdirSync(join(modules, 'sherpa-onnx-darwin-x64'))
    expect(() => assertLeanSherpaRuntime(modules, 'darwin', 'arm64')).toThrow(/only sherpa-onnx-darwin-arm64/)
    rmSync(join(modules, 'sherpa-onnx-darwin-x64'), { recursive: true })

    writeFileSync(join(modules, 'sherpa-onnx-darwin-arm64', 'model.onnx'), 'x')
    expect(() => assertLeanSherpaRuntime(modules, 'darwin', 'arm64')).toThrow(/differs from the reviewed list/)
    rmSync(join(modules, 'sherpa-onnx-darwin-arm64', 'model.onnx'))

    rmSync(join(modules, 'sherpa-onnx-node', 'addon.js'))
    expect(() => assertLeanSherpaRuntime(modules, 'darwin', 'arm64')).toThrow(/differs from the reviewed list/)
    writeFileSync(join(modules, 'sherpa-onnx-node', 'addon.js'), 'x')

    rmSync(join(modules, 'sherpa-onnx-darwin-arm64', 'sherpa-onnx.node'))
    symlinkSync('/etc/hosts', join(modules, 'sherpa-onnx-darwin-arm64', 'sherpa-onnx.node'))
    expect(() => assertLeanSherpaRuntime(modules, 'darwin', 'arm64')).toThrow(/symbolic link/)
  })
})
