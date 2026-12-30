import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { extraPosixNodeBinCandidates, extraWindowsNodeBinCandidates } from './cli-bin-candidates'

const dirs: string[] = []
const makeHome = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'metis-cli-bins-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true })
})

describe('extraPosixNodeBinCandidates', () => {
  it('finds dust installed under nvm (newest Node first), volta, mise, nodenv, n, and custom ~/.npmrc prefix', async () => {
    const home = makeHome()
    mkdirSync(join(home, '.nvm', 'versions', 'node', 'v20.11.0', 'bin'), { recursive: true })
    mkdirSync(join(home, '.nvm', 'versions', 'node', 'v22.14.0', 'bin'), { recursive: true })
    writeFileSync(join(home, '.npmrc'), '# comment\nprefix=~/.custom-npm\n')

    const candidates = await extraPosixNodeBinCandidates('dust', { HOME: home })
    const v22 = candidates.indexOf(`${home}/.nvm/versions/node/v22.14.0/bin/dust`)
    const v20 = candidates.indexOf(`${home}/.nvm/versions/node/v20.11.0/bin/dust`)
    expect(v22).toBeGreaterThan(-1)
    expect(v20).toBeGreaterThan(v22)
    expect(candidates).toContain(`${home}/.volta/bin/dust`)
    expect(candidates).toContain(`${home}/.local/share/mise/shims/dust`)
    expect(candidates).toContain(`${home}/.nodenv/shims/dust`)
    expect(candidates).toContain(`${home}/n/bin/dust`)
    expect(candidates).toContain(`${home}/.custom-npm/bin/dust`)
    expect(candidates).toContain(`${home}/Library/pnpm/dust`)
  })
})

describe('extraWindowsNodeBinCandidates', () => {
  it('includes NVM_SYMLINK, NVM_HOME, fnm, scoop, Volta, pnpm, Programs/nodejs, and custom .npmrc prefix shims', async () => {
    const home = makeHome()
    const nvmHome = join(home, 'nvm')
    const appData = join(home, 'AppData', 'Roaming')
    mkdirSync(join(nvmHome, 'v22.14.0'), { recursive: true })
    mkdirSync(join(appData, 'fnm', 'node-versions', 'v22.14.0', 'installation'), { recursive: true })
    writeFileSync(join(home, '.npmrc'), 'prefix="C:\\npm-custom"\n')

    const candidates = await extraWindowsNodeBinCandidates('dust', {
      USERPROFILE: home,
      APPDATA: appData,
      LOCALAPPDATA: 'C:\\Users\\tony\\AppData\\Local',
      NVM_SYMLINK: 'C:\\Program Files\\nodejs-nvm',
      NVM_HOME: nvmHome,
      ProgramFiles: 'C:\\Program Files'
    })
    expect(candidates.some((c) => c.endsWith('dust.cmd') && c.includes('nodejs-nvm'))).toBe(true)
    expect(candidates.some((c) => c.endsWith('dust.cmd') && c.includes('v22.14.0') && c.includes('nvm'))).toBe(true)
    expect(candidates.some((c) => c.endsWith('dust.cmd') && c.includes('fnm'))).toBe(true)
    expect(candidates.some((c) => c.endsWith('dust.cmd') && c.includes('scoop'))).toBe(true)
    expect(candidates.some((c) => c.endsWith('dust.exe') && c.includes('Volta'))).toBe(true)
    expect(candidates.some((c) => c.endsWith('dust.cmd') && c.includes('pnpm'))).toBe(true)
    expect(candidates.some((c) => c.endsWith('dust.cmd') && c.includes('Programs'))).toBe(true)
    expect(candidates.some((c) => c.endsWith('dust.cmd') && c.includes('npm-custom'))).toBe(true)
  })
})
