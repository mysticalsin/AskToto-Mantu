import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { computeWinHelperInputHash, winHelperBinaryProblem } from './build-win-helper.mjs'

const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** The first bytes of a Windows program for `machine`, followed by the names it imports. */
function program(machine: number, imports = 'KERNEL32.dll'): Buffer {
  const header = Buffer.alloc(128)
  header.writeUInt16LE(0x5a4d, 0)
  header.writeUInt32LE(64, 0x3c)
  header.writeUInt32LE(0x4550, 64)
  header.writeUInt16LE(machine, 68)
  return Buffer.concat([header, Buffer.from(`${imports}\0`, 'latin1')])
}

describe('build-win-helper', () => {
  it('accepts an x64 program that needs no C runtime, and nothing else', () => {
    expect(winHelperBinaryProblem(program(0x8664))).toBeNull()
    expect(winHelperBinaryProblem(Buffer.from('#!/bin/sh\n'))).toContain('not a Windows program')
    expect(winHelperBinaryProblem(program(0x14c))).toContain('not an x64 program')
    for (const runtime of ['VCRUNTIME140.dll', 'api-ms-win-crt-runtime-l1-1-0.dll']) {
      expect(winHelperBinaryProblem(program(0x8664, runtime)), runtime).toContain('static C runtime')
    }
  })

  it('rebuilds when a source or the linker setting changes, not when Cargo writes its output', () => {
    const root = mkdtempSync(join(tmpdir(), 'win-helper-hash-'))
    dirs.push(root)
    const crate = join(root, 'native', 'win-helper')
    for (const folder of ['src', '.cargo', 'target']) mkdirSync(join(crate, folder), { recursive: true })
    writeFileSync(join(crate, 'Cargo.toml'), '[package]\n')
    writeFileSync(join(crate, 'src', 'main.rs'), 'fn main() {}\n')
    writeFileSync(join(crate, '.cargo', 'config.toml'), '# static runtime\n')
    const first = computeWinHelperInputHash(crate, root)

    writeFileSync(join(crate, 'target', 'metis-win-helper.exe'), 'built')
    expect(computeWinHelperInputHash(crate, root)).toBe(first)

    writeFileSync(join(crate, '.cargo', 'config.toml'), '# dynamic runtime\n')
    const second = computeWinHelperInputHash(crate, root)
    expect(second).not.toBe(first)

    writeFileSync(join(crate, 'src', 'main.rs'), 'fn main() { loop {} }\n')
    expect(computeWinHelperInputHash(crate, root)).not.toBe(second)
  })
})
