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
        const quoted = (path: string): string => `'${path.replaceAll("'", "''")}'`
        // Windows gives every new process its own ProgramFiles again, so both folders are set inside PowerShell.
        const command = [
          `$env:LOCALAPPDATA = ${quoted(join(root, 'local'))}`,
          `$env:ProgramFiles = ${quoted(join(root, 'machine'))}`,
          `& ${quoted(join(DIR, 'Detect.ps1'))}`,
          'exit $LASTEXITCODE'
        ].join('; ')
        const run = () =>
          spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', command], {
            encoding: 'utf8',
            timeout: 60_000
          })
        const absent = run()
        expect([absent.status, absent.stdout.trim()]).toEqual([1, ''])
        // node.exe carries a version resource newer than the app's, so it stands in for Metis.exe.
        for (const dir of [join(root, 'local', 'Programs', 'Metis'), join(root, 'machine', 'Metis')]) {
          mkdirSync(dir, { recursive: true })
          copyFileSync(process.execPath, join(dir, 'Metis.exe'))
          const found = run()
          expect({ dir, status: found.status, stderr: found.stderr }).toEqual({ dir, status: 0, stderr: '' })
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

describe('Intune install and packaging', () => {
  const install = readFileSync(join(DIR, 'Install.ps1'), 'utf8')
  const pipeline = readFileSync(join(__dirname, '..', 'pipelines', 'windows-installer.yml'), 'utf8')

  it('asks Intune to retry while Metis runs for this user, for a bounded number of days', () => {
    expect(install).toContain('exit 1618')
    expect(install).toMatch(/SessionId -eq/)
    expect(install).toMatch(/\$waitDays = \d+/)
    expect(install).toContain('AddDays(-$waitDays)')
    expect(install.indexOf('exit 1618')).toBeLessThan(install.indexOf('Start-Process'))
    expect([...install].every((c) => c.charCodeAt(0) < 128)).toBe(true)
  })

  it('starts a new wait after a failed install, sees every user from session 0, and uninstall clears the wait', () => {
    expect(install.indexOf('Remove-Item -LiteralPath $marker')).toBeGreaterThan(install.indexOf('exit 1618'))
    expect(install.indexOf('Remove-Item -LiteralPath $marker')).toBeLessThan(install.indexOf('Start-Process'))
    expect(install).toContain('$session -eq 0 -or $_.SessionId -eq $session')
    const uninstall = readFileSync(join(DIR, 'Uninstall.ps1'), 'utf8')
    expect(uninstall.indexOf('Metis-Setup-*.waiting')).toBeGreaterThan(-1)
    expect(uninstall.indexOf('Metis-Setup-*.waiting')).toBeLessThan(uninstall.indexOf('exit 0'))
  })

  it('stamps the version being built into the published Detect.ps1 and fails if it did not take', () => {
    expect(pipeline).toMatch(/package\.json[^\n]*ConvertFrom-Json/)
    // Ported: the two PowerShell strings of -replace, unescaped the way PowerShell does it, applied to Detect.ps1.
    const [, pattern = '', replacement = ''] = /-replace "([^"]*)", "([^"]*)"/.exec(pipeline) ?? []
    const unescape = (s: string): string => s.replaceAll('`$', '$').replaceAll('$version', '9.8.7')
    expect(pattern.startsWith('(?m)')).toBe(true)
    const stamped = detect.replace(new RegExp(unescape(pattern).slice(4), 'm'), unescape(replacement))
    expect(stamped).toContain("\n$required = '9.8.7'")
    expect(pipeline).toMatch(/Contains\("`\$required = '\$version'"\)[^\n]*throw/)
    expect(pipeline).not.toMatch(/Copy-Item[^\n]*deploy\/intune\/Detect\.ps1/)
  })
})

describe('Intune policy that turns self-update off (README platform script)', () => {
  // Hosted Windows runners check out with CRLF.
  const script = /```powershell\r?\n([\s\S]*?)```/.exec(readme)?.[1] ?? ''
  const at = (text: string): number => script.indexOf(text)

  it('refuses a link or a folder or file it cannot trust, and locks the folder before writing', () => {
    expect(script).toContain('ReparsePoint')
    expect(script).toContain('.GetOwner(')
    expect(script).not.toContain('/setowner') // never take over what a user made
    // The two commands themselves, not a comment that mentions them.
    expect(at('icacls.exe $path /reset')).toBeGreaterThan(-1)
    expect(at('icacls.exe $path /reset')).toBeLessThan(at('icacls.exe $path /inheritance:r'))
    // Another policy is looked for before the folder's permissions change, and again once it is locked.
    const lock = at('\nProtect-Path $dir')
    expect(at('\nAssert-NoOtherPolicy')).toBeGreaterThan(-1)
    expect(at('\nAssert-NoOtherPolicy')).toBeLessThan(lock)
    expect(script.lastIndexOf('\nAssert-NoOtherPolicy')).toBeGreaterThan(lock)
    expect(at('Protect-Path $dir')).toBeGreaterThan(at('Assert-Ours $dir'))
    expect(at('Protect-Path $dir')).toBeLessThan(at('Set-Content'))
    expect(script).toContain('0x500D0116') // the write mask the app itself rejects (win-security.ts)
    expect(script.lastIndexOf('Assert-Ours $file')).toBeGreaterThan(at('Set-Content'))
  })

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
    const body = (name: string): string =>
      new RegExp(`function ${name}[^\\n]*\\{[\\s\\S]*?\\n\\}`).exec(script)?.[0] ?? ''
    expect(body('Stop-Policy')).toContain('exit 1')
    expect(body('Assert-NoOtherPolicy')).toMatch(/-ne \$policy\) \{\s*Stop-Policy/)
  })
})
