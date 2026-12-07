import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { delimiter, dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { addonMatchesTarget, ocrBuildCommand, stageOcrAddon } from './ocr-core-targets.mjs'

interface OcrStageProbe {
  isFile: boolean
  isSymbolicLink: boolean
  size: number
  bytes: Buffer | null
}

const ROOT = join(__dirname, '..', '..')

function thinMachO(arch: 'arm64' | 'x64'): Buffer {
  const cpu = arch === 'arm64' ? 0x0100000c : 0x01000007
  const bytes = Buffer.alloc(32)
  bytes.writeUInt32LE(0xfeedfacf, 0)
  bytes.writeUInt32LE(cpu, 4)
  return bytes
}

function fatMachO(): Buffer {
  const bytes = Buffer.alloc(8 + 40)
  bytes.writeUInt32BE(0xcafebabe, 0)
  bytes.writeUInt32BE(2, 4)
  bytes.writeUInt32BE(0x0100000c, 8)
  bytes.writeUInt32BE(0x01000007, 28)
  return bytes
}

function pe(machine: number): Buffer {
  const bytes = Buffer.alloc(0x120)
  bytes.write('MZ', 0, 'ascii')
  bytes.writeUInt32LE(0x80, 0x3c)
  bytes.write('PE\0\0', 0x80, 'ascii')
  bytes.writeUInt16LE(machine, 0x84)
  bytes.writeUInt16LE(0x20b, 0x98)
  return bytes
}

function probe(over: Partial<OcrStageProbe> = {}): OcrStageProbe {
  return { isFile: true, isSymbolicLink: false, size: 32, bytes: thinMachO('x64'), ...over }
}

describe('OCR addon ship gate', () => {
  it('accepts a thin Mach-O only for its own Mac target', () => {
    expect(addonMatchesTarget(thinMachO('arm64'), 'darwin-arm64')).toBe(true)
    expect(addonMatchesTarget(thinMachO('arm64'), 'darwin-x64')).toBe(false)
    expect(addonMatchesTarget(thinMachO('x64'), 'darwin-x64')).toBe(true)
    expect(addonMatchesTarget(thinMachO('x64'), 'darwin-arm64')).toBe(false)
    expect(addonMatchesTarget(thinMachO('x64'), 'win32-x64')).toBe(false)
    expect(addonMatchesTarget(fatMachO(), 'darwin-arm64')).toBe(false)
    expect(addonMatchesTarget(fatMachO(), 'darwin-x64')).toBe(false)
  })

  it('accepts a PE32+ x64 image only for win32-x64', () => {
    expect(addonMatchesTarget(pe(0x8664), 'win32-x64')).toBe(true)
    expect(addonMatchesTarget(pe(0x14c), 'win32-x64')).toBe(false)
    expect(addonMatchesTarget(pe(0xaa64), 'win32-x64')).toBe(false)
    expect(addonMatchesTarget(pe(0x8664), 'darwin-x64')).toBe(false)
  })

  it('rejects empty, truncated, and text bytes', () => {
    expect(addonMatchesTarget(Buffer.alloc(0), 'darwin-arm64')).toBe(false)
    expect(addonMatchesTarget(Buffer.from('not a binary'), 'win32-x64')).toBe(false)
    expect(addonMatchesTarget(Buffer.alloc(4), 'darwin-x64')).toBe(false)
    expect(addonMatchesTarget(undefined, 'darwin-arm64')).toBe(false)
  })

  it('accepts the shipped darwin-arm64 addon and refuses it for the other targets', () => {
    const shipped = readFileSync(join(ROOT, 'native', 'ocr-core', 'prebuilt', 'ocr-core.darwin-arm64.node'))
    expect(shipped.byteLength).toBeGreaterThan(1000)
    expect(addonMatchesTarget(shipped, 'darwin-arm64')).toBe(true)
    expect(addonMatchesTarget(shipped, 'darwin-x64')).toBe(false)
    expect(addonMatchesTarget(shipped, 'win32-x64')).toBe(false)
    expect(
      stageOcrAddon('darwin-arm64', {
        isFile: true,
        isSymbolicLink: false,
        size: shipped.byteLength,
        bytes: shipped
      }).action
    ).toBe('copy')
  })

  it.each(['darwin-arm64', 'darwin-x64', 'win32-x64'])(
    'copies %s only when the bytes match that target',
    (target) => {
      const arch = target.endsWith('arm64') ? 'arm64' : 'x64'
      const header = target.startsWith('win') ? pe(0x8664) : thinMachO(arch as 'arm64' | 'x64')
      const bytes = Buffer.alloc(8192)
      header.copy(bytes)
      expect(stageOcrAddon(target, probe({ size: bytes.byteLength, bytes })).action).toBe('copy')
    }
  )

  it('refuses a header-sized image even when the magic matches the target', () => {
    const mac = stageOcrAddon('darwin-x64', probe({ size: 32, bytes: thinMachO('x64') }))
    expect(mac.action).toBe('fail')
    expect(mac.message).toContain('not a built')
    expect(mac.message).toContain(
      'cargo build --release --target x86_64-apple-darwin --manifest-path native/ocr-core/Cargo.toml'
    )
    expect(mac.message).not.toContain('http://')
    expect(mac.message).not.toContain('https://')
    const win = stageOcrAddon('win32-x64', probe({ size: 0x120, bytes: pe(0x8664) }))
    expect(win.action).toBe('fail')
    expect(win.message).toContain('not a built')
    expect(win.message).toContain(
      'cargo build --release --target x86_64-pc-windows-msvc --manifest-path native/ocr-core/Cargo.toml'
    )
  })

  it('fails closed for a missing, empty, symlink, or wrong-arch addon and names the build command', () => {
    const missing = stageOcrAddon('darwin-x64', probe({ isFile: false, size: 0, bytes: null }))
    expect(missing.action).toBe('fail')
    expect(missing.message).toContain(
      'cargo build --release --target x86_64-apple-darwin --manifest-path native/ocr-core/Cargo.toml'
    )
    expect(missing.message).not.toContain('http://')
    expect(missing.message).not.toContain('https://')

    const win = stageOcrAddon('win32-x64', probe({ isFile: false, size: 0, bytes: null }))
    expect(win.message).toContain(
      'cargo build --release --target x86_64-pc-windows-msvc --manifest-path native/ocr-core/Cargo.toml'
    )

    expect(stageOcrAddon('darwin-arm64', probe({ size: 0, bytes: Buffer.alloc(0) })).action).toBe('fail')
    expect(stageOcrAddon('win32-x64', probe({ isSymbolicLink: true, bytes: pe(0x8664) })).action).toBe('fail')
    expect(stageOcrAddon('darwin-x64', probe({ bytes: thinMachO('arm64') })).message).toContain('not a built')
    expect(stageOcrAddon('linux-x64', probe()).action).toBe('fail')
  })

  it('documents the exact cargo command for each target and nothing fetched', () => {
    expect(ocrBuildCommand('darwin-arm64')).toBe(
      'cargo build --release --target aarch64-apple-darwin --manifest-path native/ocr-core/Cargo.toml'
    )
    expect(ocrBuildCommand('darwin-x64')).toBe(
      'cargo build --release --target x86_64-apple-darwin --manifest-path native/ocr-core/Cargo.toml'
    )
    expect(ocrBuildCommand('win32-x64')).toBe(
      'cargo build --release --target x86_64-pc-windows-msvc --manifest-path native/ocr-core/Cargo.toml'
    )
    expect(ocrBuildCommand('linux-x64')).toBeNull()
  })
})

describe('OCR build wiring', () => {
  it('the local build script stays offline and the CI script builds each extra target', () => {
    const script = readFileSync(join(ROOT, 'scripts', 'build-ocr-core.mjs'), 'utf8')
    const doc = readFileSync(join(ROOT, 'native', 'ocr-core', 'BUILD.md'), 'utf8')
    const ci = readFileSync(join(ROOT, 'scripts', 'ci', 'build-ocr-core-target.sh'), 'utf8')
    const workflow = readFileSync(join(ROOT, '.github', 'workflows', 'ocr-core.yml'), 'utf8')
    for (const text of [script, doc]) {
      expect(text).not.toContain('https://')
      expect(text).not.toContain('http://')
    }
    expect(script).toContain('--offline')
    expect(script).toContain('stageOcrAddon')
    expect(script).not.toContain('rustup')
    expect(doc).toContain(
      'cargo build --release --target x86_64-apple-darwin --manifest-path native/ocr-core/Cargo.toml'
    )
    expect(doc).toContain(
      'cargo build --release --target x86_64-pc-windows-msvc --manifest-path native/ocr-core/Cargo.toml'
    )
    expect(ci).toContain('CI')
    expect(ci).toContain('build-ocr-core.mjs')
    expect(workflow).toContain('darwin-x64')
    expect(workflow).toContain('win32-x64')
    expect(workflow).toContain('build-ocr-core-target.sh')
  })

  it('exits 2 and writes no addon when the Rust std is not installed', () => {
    const script = join(ROOT, 'scripts', 'build-ocr-core.mjs')
    const dest = join(ROOT, 'native', 'ocr-core', 'prebuilt', 'ocr-core.darwin-x64.node')
    const partial = join(ROOT, 'native', 'ocr-core', 'prebuilt', '.ocr-core.darwin-x64.node.partial')
    const baseEnv: Record<string, string | undefined> = {}
    for (const [key, value] of Object.entries(process.env)) {
      if (key.toLowerCase() !== 'path') baseEnv[key] = value
    }
    const cleanPath = (extra: string[]): string => [dirname(process.execPath), ...extra].join(delimiter)
    const posixPath = process.platform === 'win32' ? [] : ['/usr/bin', '/bin']
    const run = spawnSync(process.execPath, [script, '--target', 'darwin-x64', '--online'], {
      cwd: ROOT,
      encoding: 'utf8',
      env: { ...baseEnv, PATH: cleanPath(posixPath) }
    })
    expect(run.status).toBe(2)
    expect(run.stderr).toContain(
      'cargo build --release --target x86_64-apple-darwin --manifest-path native/ocr-core/Cargo.toml'
    )
    expect(run.stderr).not.toContain('http://')
    expect(run.stderr).not.toContain('https://')
    expect(existsSync(dest)).toBe(false)
    expect(existsSync(partial)).toBe(false)

    const bashBin =
      process.platform === 'win32'
        ? (['C:\\Program Files\\Git\\usr\\bin\\bash.exe', 'C:\\Program Files\\Git\\bin\\bash.exe'].find((p) =>
            existsSync(p)
          ) ?? 'bash')
        : 'bash'
    const bashExtra =
      process.platform === 'win32' && bashBin !== 'bash'
        ? [dirname(bashBin), join(dirname(bashBin), '..', 'usr', 'bin')]
        : posixPath
    const shell = spawnSync(bashBin, [join(ROOT, 'scripts', 'ci', 'build-ocr-core-target.sh'), 'win32-x64'], {
      cwd: ROOT,
      encoding: 'utf8',
      env: { ...baseEnv, CI: '', PATH: cleanPath(bashExtra) }
    })
    expect(shell.status).toBe(2)
    expect(shell.stderr).toContain(
      'cargo build --release --target x86_64-pc-windows-msvc --manifest-path native/ocr-core/Cargo.toml'
    )
    expect(existsSync(join(ROOT, 'native', 'ocr-core', 'prebuilt', 'ocr-core.win32-x64.node'))).toBe(false)
  })
})
