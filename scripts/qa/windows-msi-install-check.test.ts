import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { findMsiInstall } from './windows-msi-install-check.mjs'

const root = mkdtempSync(join(tmpdir(), 'metis-msi-test-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

describe('MSI install detection', () => {
  it('finds Metis.exe under Program Files without requiring an NSIS uninstaller', () => {
    const programs = join(root, 'Program Files')
    mkdirSync(join(programs, 'Métis'), { recursive: true })
    expect(findMsiInstall(programs)).toBeNull()
    writeFileSync(join(programs, 'Métis', 'Metis.exe'), '')
    expect(findMsiInstall(programs)).toEqual({
      dir: join(programs, 'Métis'),
      exe: join(programs, 'Métis', 'Metis.exe')
    })
  })

  it('accepts an ASCII product folder the same way', () => {
    const programs = join(root, 'PF-ascii')
    mkdirSync(join(programs, 'Metis'), { recursive: true })
    writeFileSync(join(programs, 'Metis', 'Metis.exe'), '')
    expect(findMsiInstall(programs)?.exe).toBe(join(programs, 'Metis', 'Metis.exe'))
  })
})

describe('unsigned-release-candidate Windows MSI smoke', () => {
  const workflow = readFileSync(
    join(__dirname, '..', '..', '.github', 'workflows', 'unsigned-release-candidate.yml'),
    'utf8'
  )

  it('installs, starts and uninstalls the MSI this workflow just built', () => {
    expect(workflow).toContain('node scripts/qa/windows-msi-install-check.mjs')
    expect(workflow).toMatch(/release\/Metis-\*\.msi/)
  })

  it('does not let the MSI job replace the NSIS Setup round trip', () => {
    expect(workflow).toContain('node scripts/qa/windows-install-check.mjs')
    expect(workflow).toContain('release/Metis-Setup-*.exe')
  })
})
