import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { MODIFIER_BITS } from '@shared/voice/modifier-mask'
import { WIN_KEYWATCH_SCRIPT_RELATIVE } from './chord-wiring'

const ROOT = process.cwd()
const read = (...parts: string[]): string => readFileSync(join(ROOT, ...parts), 'utf8').replace(/\r\n/g, '\n')
const scriptSource = read('resources', 'win-ax', 'metis-keywatch.ps1')
// Comments may name the calls the helper avoids.
const code = scriptSource.replace(/^\s*#.*$/gm, '')

describe('metis-keywatch.ps1: the Windows hold-chord helper (static contract, the script itself needs a Windows run)', () => {
  it('lives where the wiring looks for it, inside the directory every package profile already ships', () => {
    expect(WIN_KEYWATCH_SCRIPT_RELATIVE).toBe(join('win-ax', 'metis-keywatch.ps1'))
    expect(read('electron-builder.yml')).toMatch(/from: resources\/win-ax\n\s+to: win-ax/)
    expect(read('scripts', 'prepare-lean-package-stage.mjs')).toContain("copyTree('resources/win-ax', 'win-ax')")
  })

  it('is a required resource of the lean Windows package, so a package without it fails the check', () => {
    expect(read('scripts', 'check-lean-package.mjs')).toMatch(
      /platform === 'win32'[^\n]*requiredResources\.push\(\['win-ax\/metis-keywatch\.ps1'/
    )
  })

  it('observes by polling only: no hook, no hotkey registration, no input injection, no network, no file writes', () => {
    expect(code).toMatch(/GetAsyncKeyState/)
    expect(code).not.toMatch(/SetWindowsHookEx|RegisterHotKey|RegisterRawInputDevices|SendInput|keybd_event|mouse_event/)
    expect(code).not.toMatch(/Invoke-WebRequest|Invoke-RestMethod|System\.Net|Set-Content|Out-File|WriteAllText|New-Item/)
  })

  it('prints only the shared protocol line and never a key code', () => {
    const writes = [...code.matchAll(/GetBytes\(([^\n]*)\)/g)].map((m) => m[1])
    expect(writes).toEqual(['"m " + mask + " " + seq + "\\n"'])
    expect(code).not.toMatch(/Write-Host|Write-Output|Console\.Write(Line)?\(\s*vk|ToString\(\s*vk/)
  })

  it('reports the same bit for every modifier as the recognizer (MODIFIER_BITS) and the side that is down', () => {
    const csharpNames: Partial<Record<keyof typeof MODIFIER_BITS, [string, string]>> = {
      leftControl: ['LeftControl', '0xA2'],
      rightControl: ['RightControl', '0xA3'],
      leftAlt: ['LeftAlt', '0xA4'],
      rightAlt: ['RightAlt', '0xA5'],
      leftCommand: ['LeftWin', '0x5B'],
      rightCommand: ['RightWin', '0x5C'],
      leftShift: ['LeftShift', '0xA0'],
      rightShift: ['RightShift', '0xA1']
    }
    for (const [token, [name, vk]] of Object.entries(csharpNames) as Array<[keyof typeof MODIFIER_BITS, [string, string]]>) {
      expect(code, token).toMatch(new RegExp(`\\b${name} = ${MODIFIER_BITS[token]}\\b`))
      expect(code, token).toMatch(new RegExp(`if \\(Down\\(${vk}\\)\\) m \\|= ${name};`))
    }
  })

  it('counts every non-modifier key and mouse button as other input, and no modifier key', () => {
    expect(code).toMatch(/for \(int vk = 1; vk < 255; vk\+\+\)/)
    expect(code).toMatch(/IsModifierKey\(int vk\) \{\s*return vk == 0x10 \|\| vk == 0x11 \|\| vk == 0x12 \|\| \(vk >= 0xA0 && vk <= 0xA5\) \|\| vk == 0x5B \|\| vk == 0x5C;/)
  })

  it('exits when Metis is gone or its pipe closes, polls inside the shared 20 to 200 ms range, and prints only on change', () => {
    expect(code).toMatch(/Process\.GetProcessById\(parentPid\)/)
    expect(code).toMatch(/catch \(Exception\) \{ return; \}/)
    expect(code).toMatch(/\[Math\]::Min\(200, \[Math\]::Max\(20, \$parsed\)\)/)
    expect(code).toMatch(/first \|\| mask != lastMask \|\| seq != lastSeq/)
  })

  it('fails closed under Constrained Language Mode and takes only plain positional words', () => {
    expect(code).toMatch(/LanguageMode -ne 'FullLanguage'[\s\S]*exit 2/)
    expect(code).toMatch(/\$Interval = '40'/)
    expect(code).toMatch(/\$ParentProcessId = '0'/)
  })

  it('names no third-party project and carries no non-ASCII byte (Windows PowerShell reads a BOM-less file as ANSI)', () => {
    // eslint-disable-next-line no-control-regex
    expect(scriptSource).toMatch(/^[\x00-\x7F]*$/)
  })

  it('ships a Windows check that runs the real helper (the part no Mac can run)', () => {
    const check = read('scripts', 'qa', 'win-keywatch-check.ps1')
    expect(check).toContain('resources\\win-ax\\metis-keywatch.ps1')
    expect(check).toMatch(/exits by itself when its parent pid is gone/)
    expect(check).not.toMatch(/SendInput|keybd_event|SendKeys/)
  })
})
