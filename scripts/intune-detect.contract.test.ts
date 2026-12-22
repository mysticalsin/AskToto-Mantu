import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { configDisablesAutoUpdate } from '../src/main/updater'

// The updater is imported for its policy parser only; nothing here runs Electron.
vi.mock('electron')

const DIR = join(__dirname, '..', 'deploy', 'intune')
const detect = readFileSync(join(DIR, 'Detect.ps1'), 'utf8')
const readme = readFileSync(join(DIR, 'README.md'), 'utf8')
const { version } = JSON.parse(readFileSync(join(__dirname, '..', 'package.json'), 'utf8')) as { version: string }

const required = /^\$required = '([^']+)'/m.exec(detect)?.[1] ?? ''
const fnSource = /^function Test-MetisVersion[\s\S]*?^}/m.exec(detect)?.[0] ?? ''

/** Installed FileVersion string -> does a deployment of 2.21.3 count as already present? */
const TABLE: Array<[string, string, boolean]> = [
  ['equal', '2.21.3', true],
  ['equal with a build number', '2.21.3.20261222.1', true],
  ['newer patch', '2.21.4', true],
  ['newer minor, numeric not lexical', '2.100.0', true],
  ['older patch', '2.21.2', false],
  ['older minor, numeric not lexical', '2.9.9', false],
  ['missing version', '', false],
  ['pre-release of the deployed version', '2.21.3-beta.1', false],
  ['pre-release of a newer version', '2.22.0-beta.1', true],
  ['malformed words', 'not a version', false],
  ['malformed two parts', '2.21', false],
  ['malformed suffix', '2.21.3abc', false]
]

describe('Intune detection (deploy/intune/Detect.ps1)', () => {
  it('requires the version this repository is building, so an upgrade is applied', () => {
    expect(version).toMatch(/^\d+\.\d+\.\d+$/)
    expect(required).toBe(version)
  })

  // Ported check for hosts without PowerShell: the pattern the script matches with, applied the same way.
  it('parses and compares versions as the table says (ported from the script pattern)', () => {
    const pattern = /-notmatch '([^']+)'/.exec(fnSource)?.[1]
    expect(pattern).toBeDefined()
    const re = new RegExp(pattern as string)
    const nums = (v: string): number => v.split('.').reduce((n, part) => n * 1_000_000 + Number(part), 0)
    for (const [name, installed, expected] of TABLE) {
      const m = re.exec(installed)
      const present = !!m && (m[3] ? nums(m[1]) > nums('2.21.3') : nums(m[1]) >= nums('2.21.3'))
      expect(present, name).toBe(expected)
    }
    expect(fnSource).toContain('if ($Matches[3]) { return $core -gt [version]$required }')
    expect(fnSource).toContain('return $core -ge [version]$required')
  })

  it('reports present only with exit 0 and STDOUT, never writes to STDERR, and is plain ASCII', () => {
    expect(detect).toMatch(/Write-Output [^\n]*exit 0/)
    expect(detect.trimEnd().endsWith('exit 1')).toBe(true)
    expect(detect).not.toMatch(/Write-(Error|Warning)/)
    expect(detect).toContain('-ErrorAction SilentlyContinue')
    // Windows PowerShell 5.1 reads a file without a BOM as ANSI.
    expect([...detect].every((c) => c.charCodeAt(0) < 128)).toBe(true)
  })

  it.runIf(process.platform === 'win32')(
    'the real function returns the table on Windows PowerShell',
    () => {
      const calls = TABLE.map(([, installed]) => `[int](Test-MetisVersion '${installed}' '2.21.3')`).join('\n')
      const script = `$ProgressPreference='SilentlyContinue'\n${fnSource}\n${calls}`
      const run = spawnSync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
        { encoding: 'utf8', timeout: 60_000 }
      )
      expect(run.status).toBe(0)
      expect(run.stdout.trim().split(/\s+/)).toEqual(TABLE.map(([, , expected]) => (expected ? '1' : '0')))
    },
    90_000
  )

  it.runIf(process.platform === 'win32')(
    'the whole script finds nothing, then finds a newer per-user or per-machine exe',
    () => {
      const root = mkdtempSync(join(tmpdir(), 'metis-detect-'))
      try {
        const env = { ...process.env, LOCALAPPDATA: join(root, 'local'), ProgramFiles: join(root, 'machine') }
        const run = () =>
          spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(DIR, 'Detect.ps1')], {
            encoding: 'utf8',
            env,
            timeout: 60_000
          })
        const absent = run()
        expect([absent.status, absent.stdout.trim()]).toEqual([1, ''])
        // node.exe carries a version resource newer than the app's, so it stands in for Metis.exe.
        for (const dir of [join(root, 'local', 'Programs', 'Metis'), join(root, 'machine', 'Metis')]) {
          mkdirSync(dir, { recursive: true })
          copyFileSync(process.execPath, join(dir, 'Metis.exe'))
          const found = run()
          expect(found.status).toBe(0)
          expect(found.stdout).toContain('installed')
          rmSync(dir, { recursive: true, force: true })
        }
      } finally {
        rmSync(root, { recursive: true, force: true })
      }
    },
    180_000
  )
})

describe('Intune policy that turns self-update off (README platform script)', () => {
  const script = /```powershell\n([\s\S]*?)```/.exec(readme)?.[1] ?? ''

  it('writes JSON the updater reads as disabled, at the machine-wide path, locked to administrators', () => {
    const json = /\$policy = '([^']+)'/.exec(script)?.[1] ?? ''
    expect(configDisablesAutoUpdate(json)).toBe(true)
    expect(script).toContain('$env:ProgramData')
    expect(script).toContain('managed-config.json')
    for (const sid of ['*S-1-5-18:', '*S-1-5-32-544:', '*S-1-5-32-545:']) expect(script).toContain(sid)
    // Windows PowerShell 5.1 reads a file without a BOM as ANSI, so the accented folder name is built from its code.
    expect([...script].every((c) => c.charCodeAt(0) < 128)).toBe(true)
  })

  it('never adopts a policy file it did not write', () => {
    expect(script).toMatch(/Test-Path[\s\S]*exit 1/)
  })
})
