// F10: the Windows installer IT ships is installed, started and removed in CI.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { filesUnder, findInstall, lostUserData } from './windows-install-check.mjs'

const root = mkdtempSync(join(tmpdir(), 'metis-install-test-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

describe('install detection', () => {
  it('finds the app and its uninstaller below the per-user programs folder', () => {
    const programs = join(root, 'Programs')
    mkdirSync(join(programs, 'Metis'), { recursive: true })
    expect(findInstall(programs)).toBeNull()
    writeFileSync(join(programs, 'Metis', 'Metis.exe'), '')
    writeFileSync(join(programs, 'Metis', 'Uninstall Metis.exe'), '')
    expect(findInstall(programs)).toEqual({
      dir: join(programs, 'Metis'),
      exe: join(programs, 'Metis', 'Metis.exe'),
      uninstaller: join(programs, 'Metis', 'Uninstall Metis.exe')
    })
  })

  it('lists left-over program files and accepts an absent folder', () => {
    const left = join(root, 'left')
    mkdirSync(join(left, 'resources'), { recursive: true })
    writeFileSync(join(left, 'resources', 'app.asar'), '')
    expect(filesUnder(left)).toEqual([join(left, 'resources', 'app.asar')])
    expect(filesUnder(join(root, 'gone'))).toEqual([])
  })

  it('names user data that the uninstall removed although it promises to keep it', () => {
    const kept = join(root, 'kept.txt')
    writeFileSync(kept, 'x')
    expect(lostUserData([kept, join(root, 'removed.txt')])).toEqual([join(root, 'removed.txt')])
  })
})

describe('build.yml Windows package job', () => {
  const workflow = readFileSync(join(__dirname, '..', '..', '.github', 'workflows', 'build.yml'), 'utf8')
  const job = workflow.slice(workflow.indexOf('\n  build-windows:'))

  it('installs, starts and uninstalls the installer it just built, in bounded time', () => {
    const step = job.slice(job.indexOf('- name: Install, start and uninstall the Windows installer'))
    expect(step).toMatch(/timeout-minutes: \d+/)
    expect(step).toContain('node scripts/qa/windows-install-check.mjs')
    expect(step).toContain('release/Metis-Setup-*.exe')
  })

  it('measures the installer, not the portable exe that sorts before it', () => {
    expect(job).toContain('--installer "$(ls release/Metis-Setup-*.exe | head -n 1)"')
  })
})
