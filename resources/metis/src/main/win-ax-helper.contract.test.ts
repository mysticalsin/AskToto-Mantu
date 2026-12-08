import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// The Windows gateway is exercised on every host (hosted ubuntu, windows and macOS alike): nothing here spawns anything.
const run = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => null))
vi.mock('./mac-helper', () => ({
  macHelperPresent: () => false,
  macHelperPath: () => '/synthetic/metis-mac-helper',
  runHelperOnce: run
}))
import { WINDOWS_POWERSHELL } from './win-security'
import { parseAxFocusSnapshot, parseAxInsert } from './mac-ax-helper'
import {
  WIN_AX_INSERT_TIMEOUT_MS,
  WIN_AX_SCRIPT_RELATIVE,
  WIN_AX_SNAPSHOT_TIMEOUT_MS,
  winAxFocusSnapshotSpawnSpec,
  winAxHelperClient,
  winAxHelperPresent,
  winAxInsertSpawnSpec,
  winAxScriptPath,
  winAxServeSpawnSpec
} from './win-ax-helper'
import { inertText } from './features/dictation/dictation-insert-win'

const REPO_ROOT = process.cwd()
// A Windows checkout may carry CRLF.
const scriptSource = readFileSync(join(REPO_ROOT, 'resources', 'win-ax', 'metis-win-ax.ps1'), 'utf8').replace(
  /\r\n/g,
  '\n'
)
// Comments may name the calls the script avoids.
const script = scriptSource.replace(/^\s*#.*$/gm, '')
const swiftSource = readFileSync(join(REPO_ROOT, 'native', 'mac-helper', 'main.swift'), 'utf8').replace(/\r\n/g, '\n')

const locator = { platform: 'win32' as const, resourcesPath: 'C:\\synthetic\\resources', exists: () => true }
const HASH = 'a'.repeat(64)
const HASH_REQUEST = {
  pid: 4242,
  processStartMs: 1_700_000_000_000,
  windowId: 'w100',
  token: '42.100.4',
  valueHash: HASH,
  valueLength: 3,
  selectionLocation: 3,
  selectionLength: 0,
  text: 'synthetic dictated sentence',
  allowPaste: true
}

describe('win-ax-helper spawn specs (G24)', () => {
  it('runs the pinned System32 powershell with -File and exactly one argv word; the text is never argv', () => {
    const snapshot = winAxFocusSnapshotSpawnSpec(locator)
    const insert = winAxInsertSpawnSpec(locator)
    expect(snapshot?.command).toBe(WINDOWS_POWERSHELL)
    expect(WINDOWS_POWERSHELL).toMatch(/System32[\\/]WindowsPowerShell[\\/]v1\.0[\\/]powershell\.exe$/)
    expect(snapshot?.args.slice(0, 5)).toEqual(['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File'])
    expect(snapshot?.args.at(-1)).toBe('ax-focus-snapshot')
    expect(insert?.args.at(-1)).toBe('ax-insert')
    expect(snapshot?.args).toHaveLength(7)
    expect(insert?.args).toHaveLength(7)
    expect(snapshot?.args[5]).toContain('metis-win-ax.ps1')
    expect(snapshot?.args).not.toContain('-Command')
    expect(snapshot?.args).not.toContain('-EncodedCommand')
  })

  it('has no spec off Windows or when the packaged script is missing', () => {
    expect(winAxScriptPath({ ...locator, platform: 'darwin' })).toBeNull()
    expect(winAxScriptPath({ ...locator, platform: 'linux' })).toBeNull()
    expect(winAxScriptPath({ ...locator, exists: () => false })).toBeNull()
    expect(winAxScriptPath({ ...locator, resourcesPath: '' })).toBeNull()
    expect(winAxFocusSnapshotSpawnSpec({ ...locator, exists: () => false })).toBeNull()
    expect(winAxHelperPresent({ ...locator, platform: 'linux' })).toBe(false)
    expect(winAxHelperPresent(locator)).toBe(true)
    expect(WIN_AX_SCRIPT_RELATIVE).toMatch(/win-ax[\\/]metis-win-ax\.ps1$/)
  })
})

describe('win-ax-helper client (G24)', () => {
  beforeEach(() => run.mockClear())

  it('uses the persistent serve form: one argv word, no per-step spawn, nothing launched without the script', async () => {
    const serve = winAxServeSpawnSpec(locator)
    expect(serve?.command).toBe(WINDOWS_POWERSHELL)
    expect(serve?.args.slice(0, 5)).toEqual(['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File'])
    expect(serve?.args.at(-1)).toBe('serve')
    expect(serve?.args).toHaveLength(7)
    expect(winAxServeSpawnSpec({ ...locator, platform: 'darwin' })).toBeNull()
    // Off Windows there is no spec, so the client answers null and never spawns.
    expect(await winAxHelperClient.snapshot()).toBeNull()
    expect(await winAxHelperClient.insert({ ...HASH_REQUEST })).toBeNull()
    expect(run).not.toHaveBeenCalled()
  })
})

describe('the script speaks the macOS helper JSON (G24 parity)', () => {
  const snapshot = {
    status: 'ok',
    pid: 4242,
    bundleId: 'win:notepad',
    processStartMs: 1_700_000_000_000,
    windowId: 'w263950',
    role: 'Edit',
    subrole: null,
    token: '42.263950.4.1',
    secure: false,
    editable: true,
    terminal: false,
    valueHash: HASH,
    valueLength: 3,
    valueTooLarge: false,
    selection: { location: 3, length: 0 },
    caretRect: null,
    beforeCaret: null,
    afterCaret: null,
    secureInputApp: null
  }

  it('accepts a Windows snapshot and a permission/no_focus answer with null fields', () => {
    expect(parseAxFocusSnapshot(JSON.stringify(snapshot))).toMatchObject({
      bundleId: 'win:notepad',
      token: '42.263950.4.1'
    })
    const empty = {
      ...snapshot,
      pid: null,
      bundleId: null,
      processStartMs: null,
      windowId: null,
      role: null,
      token: null,
      valueHash: null,
      valueLength: null,
      selection: null,
      editable: false
    }
    expect(parseAxFocusSnapshot(JSON.stringify({ ...empty, status: 'permission' }))?.status).toBe('permission')
    expect(parseAxFocusSnapshot(JSON.stringify({ ...empty, status: 'no_focus' }))?.status).toBe('no_focus')
  })

  it('the script emits exactly the snapshot and insert keys the macOS helper emits', () => {
    const emitted = (block: string): string[] => {
      const body = /\[ordered\]@\{([\s\S]*?)\n\s*\}/.exec(block)?.[1] ?? ''
      return [...body.matchAll(/\b(\w+) = /g)].map((m) => m[1]!).sort()
    }
    const snapshotBlock = /function Emit-Snapshot[\s\S]*?\n}\n/.exec(script)?.[0] ?? ''
    const insertBlock = /function Emit-Insert[\s\S]*?\n}\n/.exec(script)?.[0] ?? ''
    const keys = (name: string): string[] => {
      const start = swiftSource.indexOf(`struct ${name}`)
      const close = swiftSource.indexOf('\n}\n', start)
      return [...swiftSource.slice(start, close).matchAll(/^ {4}(?:let|var) (\w+):/gm)].map((m) => m[1]!).sort()
    }
    // Swift's snapshot struct names its fields as in the JSON; the insert struct likewise.
    expect(emitted(snapshotBlock)).toEqual(Object.keys(snapshot).sort())
    expect(emitted(insertBlock)).toEqual(
      [
        'attempted',
        'clipboard',
        'method',
        'outcome',
        'reason',
        'textHash',
        'textLength',
        'sanitized',
        'terminal'
      ].sort()
    )
    expect(keys('AxInsertResult')).toEqual(emitted(insertBlock))
  })

  it.each([
    ['verified', null, 'ax'],
    ['unverified', null, 'ax'],
    ['refused', 'secure_field', 'none'],
    ['refused', 'target_changed', 'none'],
    ['refused', 'permission', 'none'],
    ['unsupported', 'unsupported', 'none']
  ])('accepts an insert answer %s/%s', (outcome, reason, method) => {
    const body = {
      outcome,
      reason,
      method,
      terminal: false,
      sanitized: false,
      textHash: outcome === 'refused' ? null : HASH,
      textLength: 3,
      clipboard: 'not_used',
      attempted: false
    }
    expect(parseAxInsert(JSON.stringify(body))).toMatchObject({ outcome, reason, method, clipboard: 'not_used' })
  })
})

describe('the script keeps the insertion invariants (G24)', () => {
  it('uses UI Automation and Unicode SendInput, never the clipboard, never Enter', () => {
    expect(script).toContain('UIAutomationClient')
    expect(script).toContain('0x0004') // KEYEVENTF_UNICODE
    expect(script).toContain('SendInput')
    expect(script).not.toMatch(
      /Set-Clipboard|Get-Clipboard|Windows\.Forms|SendKeys|VK_RETURN|\{ENTER\}|keybd_event|WScript/
    )
    expect(script).not.toMatch(/wVk = (?!0;)/)
  })

  it('reads the request from stdin and nothing from argv but the command word', () => {
    expect(script).toContain('[Console]::OpenStandardInput()')
    expect(script).toMatch(/param\(\[Parameter\(Position = 0\)\]\[string\]\$Command = ''\)/)
    expect(script).not.toMatch(/\$args\b/)
  })

  it('never writes a field value to stdout and never reads a password field', () => {
    expect(script).toMatch(/if \(\$s\.secure\) \{ return \$s \}/)
    expect(script.indexOf('if ($s.secure)')).toBeLessThan(script.indexOf('Read-Field $element'))
    // $text / .text is internal only: no Emit call receives it.
    for (const call of script.match(/Emit(?:-Snapshot|-Insert)? [^\n]*/g) ?? [])
      expect(call).not.toMatch(/\.text\b|\$text\b(?!Hash|\.Length)/)
  })

  it('refuses secure first, then compares identity and content, before any key is sent', () => {
    const compare = script.slice(script.indexOf('function Compare-Target'), script.indexOf('$first = Resolve-Focus'))
    expect(compare.indexOf('$s.secure')).toBeLessThan(compare.indexOf('$s.pid -ne $reqPid'))
    expect(compare.indexOf("'secure_field'")).toBeLessThan(compare.indexOf('$s.valueHash'))
    for (const needle of [
      '$reqPid',
      '$req.windowId',
      '$req.token',
      '$req.valueHash',
      '$reqLen',
      '$reqLoc',
      '$reqSelLen'
    ]) {
      expect(compare).toContain(needle)
    }
    const firstSend = script.indexOf('[MetisWin]::SendUnits($chunk)')
    expect(script.indexOf('$last = Resolve-Focus')).toBeLessThan(firstSend)
    expect(script.lastIndexOf('Compare-Target $last')).toBeLessThan(firstSend)
    expect(script.indexOf('[MetisWin]::ModifiersDown()')).toBeLessThan(script.indexOf('$last = Resolve-Focus'))
  })

  it('refuses a higher-integrity (elevated) target as permission, and a blocked send as permission', () => {
    expect(script).toContain('IntegrityRid')
    expect(script).toMatch(
      /\$target -lt 0 -or \(\$own -ge 0 -and \$target -gt \$own\)\) \{ return @\{ kind = 'permission'/
    )
    expect(script).toMatch(/if \(-not \$acceptedAny\) \{[\s\S]*?'refused' 'permission'/)
  })

  it('reports a partial or terminal send as unverified, and verifies only by the expected value hash', () => {
    expect(script).toMatch(/if \(-not \$complete\) \{ Emit-Insert 'unverified'/)
    expect(script).toMatch(/if \(\$terminal\) \{ Emit-Insert 'unverified'/)
    expect(script).toContain('$now.valueHash -eq (Sha256Hex $expected)')
  })

  it('an exception after the first key reports unverified, never unsupported', () => {
    const catchBlock = script.slice(script.lastIndexOf('} catch {'))
    expect(catchBlock).toMatch(/\$script:SentAny\) \{ Emit-Insert 'unverified'/)
  })

  it('classifies Windows Terminal, conhost, PowerShell ISE and cmd as terminals', () => {
    for (const name of ['windowsterminal', 'conhost', 'powershell_ise', 'cmd', 'pwsh', 'openconsole'])
      expect(script).toContain(`'${name}'`)
    for (const cls of ['CASCADIA_HOSTING_WINDOW_CLASS', 'ConsoleWindowClass', 'PseudoConsoleWindow'])
      expect(script).toContain(`'${cls}'`)
  })

  it('sanitizes with the same code points as inertText (the TypeScript twin)', () => {
    const fn = /function Get-InertText[\s\S]*?\n}\n/.exec(script)?.[0] ?? ''
    for (const point of [
      '0x0A',
      '0x0D',
      '0x09',
      '0x0B',
      '0x0C',
      '0x85',
      '0x2028',
      '0x2029',
      '0x1F',
      '0x7F',
      '0x9F',
      '0x200E',
      '0x200F',
      '0x202A',
      '0x202E',
      '0x2066',
      '0x2069',
      '0xD800',
      '0xDBFF',
      '0xDC00',
      '0xDFFF'
    ]) {
      expect(fn.toUpperCase()).toContain(point.toUpperCase())
    }
    expect(inertText('a\r\nb\tc', false)).toBe('a  b c')
    expect(inertText('x\u202Ey\u0007z\u0085', true)).toBe('xyz')
    expect(inertText('ok \u2028', true)).toBe('ok')
    expect(inertText('ok ', false)).toBe('ok ')
    expect(inertText('\ud83d\ude00 \ud83d', false)).toBe('\ud83d\ude00 ')
  })
})

describe('the script reaches the macOS safety bar (G24 hardening)', () => {
  const compare = script.slice(script.indexOf('function Compare-Target'), script.indexOf('$first = Resolve-Focus'))
  const resolve = script.slice(script.indexOf('function Resolve-Focus'), script.indexOf('function Test-StillBound'))

  it('binds the process start time: required in the request, refused when unknown or reused', () => {
    expect(script).toContain("'processStartMs'")
    expect(script).toMatch(/\$reqStart -gt 0/)
    expect(compare).toContain('$s.processStartMs -ne $reqStart')
    expect(resolve).toMatch(/\$null -eq \$startMs -or \$startMs -le 0\) \{ return @\{ kind = 'no_focus' \} \}/)
  })

  it('binds the top-level window handle of the element itself, failing closed when it cannot be determined', () => {
    expect(script).toContain('function Get-RootHwnd')
    expect(script).toContain('GetAncestor')
    expect(resolve).toMatch(/\$root -eq \[IntPtr\]::Zero -or \$root -ne \$fg\) \{ return @\{ kind = 'no_focus' \} \}/)
  })

  it('every answer carries attempted, true as soon as the OS accepted any input', () => {
    const emit = /function Emit-Insert[\s\S]*?\n}\n/.exec(script)?.[0] ?? ''
    expect(emit).toContain('attempted = [bool]$script:SentAny')
    expect(script).toMatch(/if \(\$accepted -gt 0\) \{ \$acceptedAny = \$true; \$script:SentAny = \$true \}/)
  })

  it('never reports transformed text as verified and never reads back what it changed', () => {
    expect(script).toMatch(/if \(\$sanitized\) \{ Emit-Insert 'unverified'/)
    expect(script.indexOf("if ($sanitized) { Emit-Insert 'unverified'")).toBeLessThan(
      script.indexOf('$verified = $false')
    )
  })

  it('re-checks identity, password state, foreground window and modifier keys before every chunk', () => {
    const fn = /function Test-StillBound[\s\S]*?\n}\n/.exec(script)?.[0] ?? ''
    for (const needle of ['GetForegroundWindow', 'IsPassword', 'ProcessId', 'Get-Token', 'ModifiersDown'])
      expect(fn).toContain(needle)
    const loop = script.slice(script.indexOf('while ($pos -lt $text.Length)'))
    expect(loop.indexOf('Test-StillBound')).toBeGreaterThan(-1)
    expect(loop.indexOf('Test-StillBound')).toBeLessThan(loop.indexOf('[MetisWin]::SendUnits($chunk)'))
  })

  it('lets a console window differ from its UIA provider pid only for a verified console-host pair, bound to the element', () => {
    const pair = /function Test-ConsoleHostPair[\s\S]*?\n}\n/.exec(script)?.[0] ?? ''
    expect(pair.length).toBeGreaterThan(0)
    // Only console host classes, with their own provider images.
    expect(script).toMatch(
      /\$ConsoleHostImages = @\{ 'ConsoleWindowClass' = @\('conhost', 'openconsole'\); 'CASCADIA_HOSTING_WINDOW_CLASS' = @\('windowsterminal'\) \}/
    )
    for (const needle of [
      'ContainsKey($cls)',
      '$ownerPid -eq $elementPid',
      '-notcontains $elementProc.ProcessName.ToLowerInvariant()',
      '$elementStart -le 0 -or $ownerStart -le 0',
      'Win32_Process',
      'ParentProcessId',
      '$elementStart -le $ownerStart',
      '$ownerStart -le $elementStart'
    ])
      expect(pair).toContain(needle)
    // Fail closed: any exception or unmatched relation is not a pair.
    expect(pair).toMatch(/catch \{ return \$false \}/)
    expect(pair.trimEnd().split('\n').at(-2)).toContain('return $false')
    // Resolve-Focus: a differing pid is no_focus unless it is a pair; then the snapshot binds to the element's pid
    // and is forced onto the terminal path (inert typing, never verified).
    const resolve = /function Resolve-Focus[\s\S]*?\n}\n/.exec(script)?.[0] ?? ''
    expect(resolve).toContain(
      "if (-not (Test-ConsoleHostPair $fg $bindPid ([int]$info.ProcessId))) { return @{ kind = 'no_focus' } }"
    )
    expect(resolve).toContain('$bindPid = [int]$info.ProcessId')
    expect(resolve).toContain('$pidValue = $bindPid')
    expect(resolve).toContain('(Test-Terminal $procName $cls $info) -or $consolePair')
    expect(resolve.indexOf('Test-ConsoleHostPair')).toBeLessThan(resolve.indexOf('Get-RootHwnd'))
    // The element must still live in the foreground window itself.
    expect(resolve).toContain('$root -ne $fg')
  })

  it('the readback re-binds process, start and window, and the last look keeps the terminal class', () => {
    const readback = script.slice(script.indexOf('$verified = $false'))
    for (const needle of [
      '$now.pid -eq $reqPid',
      '$now.processStartMs -eq $reqStart',
      '$now.windowId -eq $req.windowId'
    ])
      expect(readback).toContain(needle)
    expect(script).toMatch(/\$last\.terminal -ne \$terminal/)
  })

  it('terminal and unknown hosts take the terminal path: wider host list, name heuristics, fail closed', () => {
    for (const name of [
      'windowsterminal',
      'conhost',
      'openconsole',
      'powershell_ise',
      'pwsh',
      'cmd',
      'wsl',
      'wslhost',
      'bash',
      'putty',
      'mobaxterm',
      'hyper',
      'termius'
    ])
      expect(script).toContain(`'${name}'`)
    expect(script).toMatch(/terminal\|console/)
    const fn = /function Test-Terminal[\s\S]*?\n}\n/.exec(script)?.[0] ?? ''
    expect(fn).toMatch(/catch \{ return \$true \}/)
    expect(fn).toMatch(/\[string\]::IsNullOrEmpty\(\$cls\)/)
  })

  it('refuses a field that names itself a password even when it does not set IsPassword', () => {
    expect(resolve).toMatch(/pass\(word\|code\|phrase\)/)
    expect(resolve).toMatch(/\$s\.secure = /)
  })

  it('has a watchdog armed before stdin is read, which answers from a preset line and exits', () => {
    expect(script).toContain('[MetisWin]::Arm(')
    expect(script.indexOf('[MetisWin]::Arm(')).toBeLessThan(script.indexOf('[Console]::OpenStandardInput()'))
    expect(script).toContain('Environment.Exit(0)')
    expect(script).toContain('ClaimOutput')
    // The line is replaced by an "attempted, unverified" one just before the first key.
    expect(script.indexOf('[MetisWin]::SetTimeoutJson(')).toBeLessThan(script.indexOf('[MetisWin]::SendUnits($chunk)'))
    expect(script).toMatch(/SetTimeoutJson\([^)]*unverified/)
  })

  it('its internal deadlines stay below the TypeScript kill, so the script answers first', () => {
    const budget = (name: string): number => Number(new RegExp(`\\$${name} = (\\d+)`).exec(script)?.[1])
    expect(budget('SnapshotBudgetMs')).toBeGreaterThan(0)
    expect(budget('InsertBudgetMs')).toBeGreaterThan(0)
    // Leaves room for the PowerShell start and the first Add-Type compile.
    expect(budget('SnapshotBudgetMs') + 2_000).toBeLessThanOrEqual(WIN_AX_SNAPSHOT_TIMEOUT_MS)
    expect(budget('InsertBudgetMs') + 4_000).toBeLessThanOrEqual(WIN_AX_INSERT_TIMEOUT_MS)
  })

  it('writes nothing but its one JSON line: no host, error, verbose or file output, no text in argv', () => {
    expect(script).not.toMatch(
      /Write-(Host|Output|Error|Warning|Verbose|Debug|Information)|Out-File|Start-Transcript|Add-Content|Set-Content|\[Console\]::Error|\$PSBoundParameters|\$MyInvocation\.Line/
    )
    expect(script).not.toMatch(/\$args\b/)
  })
})

describe('the script serves one request line at a time (persistent helper)', () => {
  it('has a serve word that compiles once, reads request lines from stdin and exits when stdin closes', () => {
    expect(script).toContain("$Command -ne 'serve'")
    expect(script).toMatch(/\^\(ax-focus-snapshot\|ax-insert\|ping\)/)
    expect(script).toMatch(/\$line = \$in\.ReadLine\(\)\s*\n\s*if \(\$null -eq \$line\) \{ break \}/)
    expect(script.match(/Add-Type -TypeDefinition/g)).toHaveLength(1)
  })

  it('re-arms the watchdog per request, resets SentAny per request, and never replays', () => {
    const serve = script.slice(script.indexOf('if ($serving) {\n  $in ='))
    expect(serve.indexOf('[MetisWin]::Arm(')).toBeLessThan(serve.indexOf('Invoke-Ax $word'))
    expect(serve.indexOf('Invoke-Ax $word')).toBeLessThan(serve.indexOf('[MetisWin]::Disarm()'))
    const invoke = script.slice(script.indexOf('function Invoke-Ax'), script.indexOf('if ($serving) {\n  $in ='))
    expect(invoke).toContain('$script:SentAny = $false')
    expect(invoke).not.toMatch(/\bexit\b/)
    expect(script).toMatch(/public static void Arm\(int ms, string json\) \{\s*Disarm\(\);/)
  })

  it('answers the one-shot words through the same function, and a constrained host stops serving', () => {
    expect(script).toMatch(/Invoke-Ax \$Command \$null/)
    expect(script).toMatch(/function Fail-Unsupported\(\) \{\s*if \(\$serving\) \{ exit 2 \}/)
  })
})

describe('the script ships (G24)', () => {
  it('is staged and required by the lean Windows package', () => {
    const stage = readFileSync(join(REPO_ROOT, 'scripts', 'prepare-lean-package-stage.mjs'), 'utf8')
    const check = readFileSync(join(REPO_ROOT, 'scripts', 'check-lean-package.mjs'), 'utf8')
    const builder = readFileSync(join(REPO_ROOT, 'electron-builder.yml'), 'utf8')
    expect(stage).toContain("copyTree('resources/win-ax', 'win-ax')")
    expect(check).toContain("'win-ax/metis-win-ax.ps1'")
    expect(builder).toMatch(/from: resources\/win-ax\s+to: win-ax/)
  })
})
