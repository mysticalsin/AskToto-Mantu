import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { afterEach, describe, expect, it } from 'vitest'
import { checkTinyAsrVendor, vendorProblems } from './check-tinyasr-vendor.mjs'
import { signedPayloadPaths } from './lib/package-inventory.mjs'
import {
  stageTinyAsrAddon,
  TINYASR_RUST_TARGETS,
  tinyAsrBuildCommand,
  tinyAsrPrebuiltRelative
} from './lib/tinyasr-core-targets.mjs'

const root = join(__dirname, '..')
const read = (path: string): string => readFileSync(join(root, path), 'utf8')
const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** The smallest bytes the staging gate reads as a built addon of a target. */
function builtAddon(target: string): Buffer {
  const bytes = Buffer.alloc(16_384)
  if (target === 'win32-x64') {
    bytes.write('MZ', 0, 'ascii')
    bytes.writeUInt32LE(0x80, 0x3c)
    bytes.write('PE\0\0', 0x80, 'ascii')
    bytes.writeUInt16LE(0x8664, 0x84)
    bytes.writeUInt16LE(0x20b, 0x80 + 24)
  } else {
    bytes.writeUInt32LE(0xfeedfacf, 0)
    bytes.writeUInt32LE(target === 'darwin-arm64' ? 0x0100000c : 0x01000007, 4)
  }
  return bytes
}

const probe = (bytes: Buffer) => ({ isFile: true, isSymbolicLink: false, size: bytes.byteLength, bytes })

describe('TinyASR addon staging', () => {
  it('ships only a built binary of the target', () => {
    for (const target of TINYASR_RUST_TARGETS) {
      expect(stageTinyAsrAddon(target, probe(builtAddon(target))).action, target).toBe('copy')
      for (const other of TINYASR_RUST_TARGETS.filter((t) => t !== target))
        expect(stageTinyAsrAddon(target, probe(builtAddon(other))).action, `${other} as ${target}`).toBe('fail')
      expect(stageTinyAsrAddon(target, probe(Buffer.alloc(100))).action).toBe('fail')
      const missing = stageTinyAsrAddon(target, { isFile: false, isSymbolicLink: false, size: 0, bytes: null })
      expect(missing.message).toContain(tinyAsrBuildCommand(target))
    }
  })

  it('counts the addon as a payload the installer signs, per target', () => {
    expect(signedPayloadPaths('win32', 'x64')).toContain('tinyasr-core/tinyasr-core.win32-x64.node')
    expect(signedPayloadPaths('darwin', 'arm64')).toContain('tinyasr-core/tinyasr-core.darwin-arm64.node')
    expect(tinyAsrPrebuiltRelative('darwin-x64')).toBe('native/tinyasr-core/prebuilt/tinyasr-core.darwin-x64.node')
  })

  it('is packaged, kept out of git and built by every packaging chain', () => {
    const builder = read('electron-builder.yml')
    expect(builder).toContain('from: native/tinyasr-core/prebuilt')
    expect(builder).toMatch(/x64ArchFiles: .*[{,]tinyasr-core[,}]/)
    expect(read('.gitignore')).toContain('native/tinyasr-core/prebuilt/')
    for (const file of ['scripts/prepare-lean-package-stage.mjs', 'scripts/check-lean-package.mjs'])
      expect(read(file), file).toContain('stageTinyAsrAddon')
    for (const file of [
      '.github/workflows/build.yml',
      '.github/workflows/release.yml',
      'pipelines/mac-installer.yml',
      'pipelines/windows-installer.yml'
    ])
      expect(read(file), file).toContain('scripts/ci/build-tinyasr-core-target.sh')
  })
})

describe('vendored speech library', () => {
  it('matches its list of checksums, and keeps its bytes on every checkout', () => {
    expect(checkTinyAsrVendor()).toEqual([])
    expect(read('.gitattributes')).toContain('native/tinyasr-core/vendor/** -text')
  })

  it('names a changed, a missing and an added file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'metis-vendor-'))
    dirs.push(dir)
    mkdirSync(join(dir, 'src'))
    writeFileSync(join(dir, 'src', 'lib.rs'), 'changed')
    writeFileSync(join(dir, 'extra.rs'), 'added')
    const sum = createHash('sha256').update('original').digest('hex')
    expect(vendorProblems(dir, `${sum}  src/lib.rs\n${sum}  src/gone.rs\n`)).toEqual([
      'changed: src/lib.rs',
      'missing: src/gone.rs',
      'not listed: extra.rs'
    ])
    expect(vendorProblems(dir, '')).not.toEqual([])
  })
})
