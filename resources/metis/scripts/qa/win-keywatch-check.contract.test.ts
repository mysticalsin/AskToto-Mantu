import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const check = readFileSync(join(process.cwd(), 'scripts', 'qa', 'win-keywatch-check.ps1'), 'utf8').replace(
  /\r\n/g,
  '\n'
)

describe('win-keywatch-check also drives metis-win-ax.ps1 serve (BTN-06)', () => {
  it('keeps the keywatch check and adds a pinned win-ax serve check', () => {
    expect(check).toContain('System32\\WindowsPowerShell\\v1.0\\powershell.exe')
    expect(check).toContain('resources\\win-ax\\metis-keywatch.ps1')
    const at = check.indexOf('resources\\win-ax\\metis-win-ax.ps1')
    expect(at).toBeGreaterThan(-1)
    const ax = check.slice(at)
    expect(ax).toContain('$info.FileName = $ps')
    expect(ax).toContain('-NoProfile -NonInteractive -ExecutionPolicy Bypass')
    expect(ax).toContain('serve')
    expect(ax.indexOf("'ping'")).toBeGreaterThan(-1)
    expect(ax.indexOf("'ping'")).toBeLessThan(ax.indexOf("'ax-focus-snapshot'"))
    expect(ax).toContain('pong')
    expect(ax).toContain('no_focus')
    expect(ax).toContain('permission')
    expect(ax.indexOf("'ax-focus-snapshot'")).toBeLessThan(ax.indexOf('BaseStream.Close()'))
    expect(ax.indexOf('BaseStream.Close()')).toBeLessThan(ax.indexOf('WaitForExit(5000)'))
    expect(ax).toContain('ExitCode')
    expect(ax).toMatch(/\$code -eq 0|\$exitCode -eq 0/)
    const tail = ax.slice(ax.indexOf('finally'))
    expect(tail).toContain('.Kill()')
    expect(check.indexOf('resources\\win-ax\\metis-win-ax.ps1')).toBeLessThan(check.lastIndexOf('if ($failed)'))
    expect(check).toContain('exit 0')
    expect(check).not.toMatch(/\{\"cmd\":\"ping\"\}/)
  })
})
