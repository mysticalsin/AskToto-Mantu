import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmodSync,
  cpSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { FUSE_POLICY, FUSE_SENTINEL, parseFuseWires } from './electron-fuses.mjs'
import { DRIVEN_APP_LABEL, INSPECT_FUSE_INDEX, prepareInspectableCopy } from './inspectable-copy.mjs'

const HARDENED_WIRE = Object.entries(FUSE_POLICY)
  .sort(([a], [b]) => Number(a) - Number(b))
  .map(([, rule]) => ((rule as { enabled: boolean }).enabled ? '1' : '0'))
  .join('')

function binaryWith(wire: string, slices = 1): Buffer {
  const one = Buffer.concat([
    Buffer.from('MZ-synthetic-prefix'),
    Buffer.from(FUSE_SENTINEL),
    Buffer.from([1, wire.length]),
    Buffer.from(wire),
    Buffer.from('-synthetic-suffix')
  ])
  return Buffer.concat(Array.from({ length: slices }, () => one))
}

const roots: string[] = []
function temp(): string {
  const dir = mkdtempSync(join(tmpdir(), 'metis-inspectable-test-'))
  roots.push(dir)
  return dir
}
afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** Hash of every file under `dir`, so "the shipped dir is unchanged" is a byte-level claim. */
function treeDigest(dir: string): string {
  const hash = createHash('sha256')
  const walk = (current: string) => {
    for (const entry of readdirSync(current, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = join(current, entry.name)
      if (entry.isDirectory()) walk(full)
      else hash.update(full.slice(dir.length)).update(readFileSync(full))
    }
  }
  walk(dir)
  return hash.digest('hex')
}

function windowsApp(wire = HARDENED_WIRE) {
  const dir = join(temp(), 'Metis')
  mkdirSync(join(dir, 'resources'), { recursive: true })
  writeFileSync(join(dir, 'Metis.exe'), binaryWith(wire))
  writeFileSync(join(dir, 'Uninstall Metis.exe'), 'uninstaller')
  writeFileSync(join(dir, 'resources', 'app.asar'), 'asar-bytes')
  return { dir, exe: join(dir, 'Metis.exe') }
}

describe('prepareInspectableCopy (Windows layout)', () => {
  it('copies the app and differs from the shipped exe by exactly one fuse byte', () => {
    const app = windowsApp()
    const copy = prepareInspectableCopy(app.exe, { platform: 'win32', parentDir: temp() })
    const shipped = readFileSync(app.exe)
    const driven = readFileSync(copy.exe)
    expect(copy.changedBytes).toBe(1)
    expect(copy.description).toBe(DRIVEN_APP_LABEL)
    expect(driven.length).toBe(shipped.length)
    expect([...shipped].filter((byte, i) => byte !== driven[i])).toHaveLength(1)
    const wire = parseFuseWires(driven)[0]
    expect(String.fromCharCode(wire.states[INSPECT_FUSE_INDEX])).toBe('1')
    const shippedWire = parseFuseWires(shipped)[0]
    for (let i = 0; i < shippedWire.states.length; i += 1) {
      if (i !== INSPECT_FUSE_INDEX) expect(wire.states[i]).toBe(shippedWire.states[i])
    }
    expect(readFileSync(join(copy.dir, 'resources', 'app.asar'), 'utf8')).toBe('asar-bytes')
    copy.cleanup()
  })

  it('accepts the directory as well as the exe, and leaves the shipped dir byte-identical', () => {
    const app = windowsApp()
    const before = treeDigest(app.dir)
    const copy = prepareInspectableCopy(app.dir, { platform: 'win32', parentDir: temp() })
    expect(copy.exe.endsWith('Metis.exe')).toBe(true)
    expect(copy.exe.startsWith(app.dir)).toBe(false)
    expect(copy.shippedExe).toBe(app.exe)
    expect(treeDigest(app.dir)).toBe(before)
    copy.cleanup()
    expect(treeDigest(app.dir)).toBe(before)
  })

  it('places the copy under the requested parent (a sibling of the install or inside a profile)', () => {
    const app = windowsApp()
    const parent = join(temp(), 'profile', 'Programs')
    const copy = prepareInspectableCopy(app.exe, { platform: 'win32', parentDir: parent })
    expect(copy.workDir.startsWith(parent)).toBe(true)
    expect(existsSync(copy.exe)).toBe(true)
  })

  it('cleanup removes the whole copy, is idempotent, and reports success', () => {
    const app = windowsApp()
    const copy = prepareInspectableCopy(app.exe, { platform: 'win32', parentDir: temp() })
    expect(existsSync(copy.workDir)).toBe(true)
    expect(copy.cleanup()).toBe(true)
    expect(existsSync(copy.workDir)).toBe(false)
    expect(copy.cleanup()).toBe(true)
    expect(existsSync(app.exe)).toBe(true)
  })

  it('refuses a shipped package whose inspector fuse is already on, and copies nothing', () => {
    const app = windowsApp(
      HARDENED_WIRE.slice(0, INSPECT_FUSE_INDEX) + '1' + HARDENED_WIRE.slice(INSPECT_FUSE_INDEX + 1)
    )
    const parent = temp()
    expect(() => prepareInspectableCopy(app.exe, { platform: 'win32', parentDir: parent })).toThrow(
      /does not match the fuse policy[\s\S]*EnableNodeCliInspectArguments/
    )
    expect(readdirSync(parent)).toEqual([])
  })

  it('refuses a package with a weakened policy fuse elsewhere, and one with no fuse wire', () => {
    const runAsNodeOn = '1' + HARDENED_WIRE.slice(1)
    expect(() => prepareInspectableCopy(windowsApp(runAsNodeOn).exe, { platform: 'win32', parentDir: temp() })).toThrow(
      /RunAsNode/
    )
    const bare = windowsApp()
    writeFileSync(bare.exe, 'MZ no wire here')
    expect(() => prepareInspectableCopy(bare.exe, { platform: 'win32', parentDir: temp() })).toThrow(/fuse policy/)
  })

  it('fails closed when the directory has no single launch exe', () => {
    const dir = temp()
    writeFileSync(join(dir, 'Uninstall Metis.exe'), 'x')
    expect(() => prepareInspectableCopy(dir, { platform: 'win32', parentDir: temp() })).toThrow(/exactly one launch/)
  })
})

describe('prepareInspectableCopy (macOS layout)', () => {
  function macApp() {
    const dir = join(temp(), 'Metis.app')
    const framework = join(dir, 'Contents', 'Frameworks', 'Electron Framework.framework', 'Versions', 'A')
    mkdirSync(framework, { recursive: true })
    mkdirSync(join(dir, 'Contents', 'MacOS'), { recursive: true })
    writeFileSync(join(framework, 'Electron Framework'), binaryWith(HARDENED_WIRE, 2))
    writeFileSync(join(dir, 'Contents', 'MacOS', 'Metis'), '#!/bin/sh\n')
    chmodSync(join(dir, 'Contents', 'MacOS', 'Metis'), 0o755)
    return { dir, framework: join(framework, 'Electron Framework') }
  }

  it('flips one byte per universal slice, copies with ditto, and re-signs only the copy ad hoc', () => {
    const app = macApp()
    const calls: Array<[string, string[]]> = []
    const run = ((file: string, args: string[]) => {
      calls.push([file, args])
      if (file === 'ditto') cpSync(args[0], args[1], { recursive: true, verbatimSymlinks: true })
    }) as never
    const before = treeDigest(app.dir)
    const copy = prepareInspectableCopy(join(app.dir, 'Contents', 'MacOS', 'Metis'), {
      platform: 'darwin',
      parentDir: temp(),
      run
    })
    expect(copy.changedBytes).toBe(2)
    expect(copy.wires).toBe(2)
    expect(copy.dir.endsWith('Metis.app')).toBe(true)
    expect(copy.exe).toBe(join(copy.dir, 'Contents', 'MacOS', 'Metis'))
    // Windows has no execute bit, so only POSIX can assert that the copy kept it.
    if (process.platform !== 'win32') expect(statSync(copy.exe).mode & 0o111).not.toBe(0)
    const sign = calls.find(([file]) => file === 'codesign')
    expect(sign?.[1].slice(0, 4)).toEqual(['--force', '--deep', '--sign', '-'])
    expect(sign?.[1].at(-1)).toBe(copy.dir)
    expect(sign?.[1]).not.toContain(app.dir)
    expect(treeDigest(app.dir)).toBe(before)
    copy.cleanup()
    expect(existsSync(copy.workDir)).toBe(false)
  })

  it('removes the half-built copy when signing fails', () => {
    const app = macApp()
    const parent = temp()
    const run = ((file: string, args: string[]) => {
      if (file === 'ditto') cpSync(args[0], args[1], { recursive: true, verbatimSymlinks: true })
      else throw new Error('codesign refused')
    }) as never
    expect(() => prepareInspectableCopy(app.dir, { platform: 'darwin', parentDir: parent, run })).toThrow(
      'codesign refused'
    )
    expect(readdirSync(parent)).toEqual([])
  })

  // Real file operations, no fake copier: the shipped bundle's bytes, mode, inode and mtime must be identical
  // after the copy is prepared and the inspector fuse is flipped on the copy.
  function fileState(path: string) {
    const stat = statSync(path)
    return { ino: stat.ino, dev: stat.dev, mode: stat.mode, mtimeMs: stat.mtimeMs, size: stat.size }
  }

  it.skipIf(process.platform !== 'darwin')(
    'leaves the shipped bundle byte-identical when copied with the real ditto',
    () => {
      const app = macApp()
      const shippedBinary = app.framework
      const bytesBefore = readFileSync(shippedBinary)
      const stateBefore = fileState(shippedBinary)
      const launcherBefore = fileState(join(app.dir, 'Contents', 'MacOS', 'Metis'))
      const before = treeDigest(app.dir)
      // Real ditto; only codesign is stubbed because the fixture is not a signable Mach-O.
      const run = ((file: string, args: string[]) => {
        if (file === 'ditto') execFileSync(file, args)
      }) as never
      const copy = prepareInspectableCopy(app.dir, { platform: 'darwin', parentDir: temp(), run })
      const copiedBinary = join(
        copy.dir,
        'Contents',
        'Frameworks',
        'Electron Framework.framework',
        'Versions',
        'A',
        'Electron Framework'
      )
      expect(copy.changedBytes).toBe(2)
      expect(treeDigest(app.dir)).toBe(before)
      expect(readFileSync(shippedBinary).equals(bytesBefore)).toBe(true)
      expect(fileState(shippedBinary)).toEqual(stateBefore)
      expect(fileState(join(app.dir, 'Contents', 'MacOS', 'Metis'))).toEqual(launcherBefore)
      // The copy is a distinct file that differs from the shipped one by exactly the two fuse bytes.
      expect(statSync(copiedBinary).ino).not.toBe(stateBefore.ino)
      const copied = readFileSync(copiedBinary)
      expect([...bytesBefore].filter((byte, i) => byte !== copied[i])).toHaveLength(2)
      copy.cleanup()
      expect(treeDigest(app.dir)).toBe(before)
    }
  )

  it.skipIf(process.platform === 'win32')(
    'never writes through a hard link: a storage-sharing copier cannot alter the shipped binary',
    () => {
      const app = macApp()
      const bytesBefore = readFileSync(app.framework)
      const stateBefore = fileState(app.framework)
      const before = treeDigest(app.dir)
      // A worst-case copier that hard-links every file (real links, real fs): an in-place write would change both trees.
      const linkTree = (from: string, to: string) => {
        mkdirSync(to, { recursive: true })
        for (const entry of readdirSync(from, { withFileTypes: true })) {
          if (entry.isDirectory()) linkTree(join(from, entry.name), join(to, entry.name))
          else linkSync(join(from, entry.name), join(to, entry.name))
        }
      }
      const run = ((file: string, args: string[]) => {
        if (file === 'ditto') linkTree(args[0], args[1])
      }) as never
      const copy = prepareInspectableCopy(app.dir, { platform: 'darwin', parentDir: temp(), run })
      expect(treeDigest(app.dir)).toBe(before)
      expect(readFileSync(app.framework).equals(bytesBefore)).toBe(true)
      expect(fileState(app.framework)).toEqual(stateBefore)
      copy.cleanup()
    }
  )
})
