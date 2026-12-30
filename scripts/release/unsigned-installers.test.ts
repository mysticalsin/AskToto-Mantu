import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  ARTIFACT_FAIL_BYTES,
  assembleUnsignedInstallers,
  optionalAssetNames,
  provenanceProblems,
  requiredAssetNames,
  sizeProblems,
  UNSIGNED_MAC_ARCH,
  UNSIGNED_SCHEMA,
  unsignedSetProblems
} from './unsigned-installers.mjs'

const VERSION = '2.22.0'
const required = requiredAssetNames(VERSION)
const env = {
  GITHUB_SHA: 'a'.repeat(40),
  GITHUB_RUN_ID: '42',
  GITHUB_RUN_ATTEMPT: '1',
  GITHUB_REPOSITORY: 'mysticalsin/AskToto-Mantu',
  GITHUB_SERVER_URL: 'https://github.com'
}

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function scratch(prefix: string) {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

function seed(dir: string, names: string[], body = 'metis') {
  mkdirSync(dir, { recursive: true })
  for (const name of names) writeFileSync(join(dir, name), body)
}

describe('unsigned customer installer names', () => {
  it('uses the version this repository is building', () => {
    const pkg = JSON.parse(readFileSync(join(__dirname, '..', '..', 'package.json'), 'utf8')) as {
      version: string
    }
    expect(pkg.version).toBe(VERSION)
    expect(requiredAssetNames(pkg.version)).toEqual(required)
  })

  it('requires one lean arm64 DMG, the NSIS Setup EXE, and the per-machine MSI', () => {
    expect(required).toEqual({
      dmg: 'Metis-2.22.0-arm64.dmg',
      exe: 'Metis-Setup-2.22.0.exe',
      msi: 'Metis-2.22.0.msi'
    })
    expect(optionalAssetNames(VERSION).zip).toBe('Metis-2.22.0-arm64.zip')
    expect(UNSIGNED_MAC_ARCH).toBe('arm64')
  })

  it('fails when any of the three customer installers is missing', () => {
    expect(unsignedSetProblems([required.exe, required.msi], VERSION)).toEqual([
      'missing required installer: Metis-2.22.0-arm64.dmg'
    ])
    expect(unsignedSetProblems([required.dmg, required.msi], VERSION)).toEqual([
      'missing required installer: Metis-Setup-2.22.0.exe'
    ])
    expect(unsignedSetProblems([required.dmg, required.exe], VERSION)).toEqual([
      'missing required installer: Metis-2.22.0.msi'
    ])
  })

  it('refuses Portable and a misnamed installer so the EXE path cannot be swapped', () => {
    expect(
      unsignedSetProblems(
        [required.dmg, required.exe, required.msi, 'Metis-Portable-2.22.0.exe'],
        VERSION
      )
    ).toContain('Metis-Portable-2.22.0.exe is QA-only Portable and must not be in the unsigned customer set')
    expect(unsignedSetProblems([required.dmg, 'Metis-2.22.0.exe', required.msi], VERSION)).toEqual([
      'missing required installer: Metis-Setup-2.22.0.exe',
      'unexpected installer name: Metis-2.22.0.exe'
    ])
  })

  it('rejects a file at or over the 1.9 GiB GitHub asset gate', () => {
    expect(sizeProblems([{ name: required.msi, size: ARTIFACT_FAIL_BYTES }])[0]).toMatch(/Metis-2\.22\.0\.msi/)
    expect(sizeProblems([{ name: required.exe, size: 12 }])).toEqual([])
  })
})

describe('assembleUnsignedInstallers', () => {
  it('copies the three installers, hashes them, and writes provenance and SHA256SUMS', async () => {
    const source = scratch('unsigned-src-')
    const out = scratch('unsigned-out-')
    seed(source, Object.values(required))
    const provenance = await assembleUnsignedInstallers({
      sourceDir: source,
      outDir: out,
      version: VERSION,
      env
    })
    expect(provenance.schema).toBe(UNSIGNED_SCHEMA)
    expect(provenance.signed).toBe(false)
    expect(provenance.profile).toBe('lean')
    expect(provenance.assets.map((asset: { name: string }) => asset.name)).toEqual([
      required.dmg,
      required.exe,
      required.msi
    ])
    const sums = readFileSync(join(out, 'SHA256SUMS.txt'), 'utf8')
    for (const name of Object.values(required)) {
      expect(sums).toContain(`  ${name}`)
      expect(readFileSync(join(out, name), 'utf8')).toBe('metis')
    }
    expect(provenanceProblems(JSON.parse(readFileSync(join(out, 'provenance.json'), 'utf8')), env)).toEqual([])
  })

  it('keeps a zip in the checksums when present, still requiring the three customer installers', async () => {
    const source = scratch('unsigned-zip-')
    const out = scratch('unsigned-zip-out-')
    seed(source, [...Object.values(required), optionalAssetNames(VERSION).zip])
    const provenance = await assembleUnsignedInstallers({
      sourceDir: source,
      outDir: out,
      version: VERSION,
      env
    })
    expect(provenance.assets.map((asset: { name: string }) => asset.name)).toContain('Metis-2.22.0-arm64.zip')
  })

  it('throws before writing sums when the MSI is absent', async () => {
    const source = scratch('unsigned-missing-')
    const out = scratch('unsigned-missing-out-')
    seed(source, [required.dmg, required.exe])
    await expect(
      assembleUnsignedInstallers({ sourceDir: source, outDir: out, version: VERSION, env })
    ).rejects.toThrow(/missing required installer: Metis-2\.22\.0\.msi/)
    expect(() => readFileSync(join(out, 'SHA256SUMS.txt'))).toThrow()
  })
})
