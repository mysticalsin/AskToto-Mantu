import { describe, expect, it } from 'vitest'
import { readModuleSource } from '../test-helpers/module-source'

const DOT = /process\.env\s*(?:\?\.)?\s*\.\s*(?:SystemRoot|windir|ComSpec|SHELL)\b/i
const BRACKET = /process\.env\s*(?:\?\.)?\s*\[\s*['"](?:SystemRoot|windir|ComSpec|SHELL)['"]\s*\]/i

function stripComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
}

function rawEnvHits(text: string): string[] {
  const hits: string[] = []
  for (const line of stripComments(text).split('\n')) {
    if (DOT.test(line) || BRACKET.test(line)) hits.push(line.trim())
  }
  return hits
}

const CALL_SITES = [
  './win-security',
  './cli',
  './desktop-adapters',
  './graphify',
  './managed-node',
  './features/spoken-replies/tts-adapter'
] as const

describe('system tool paths do not read raw SystemRoot, windir, ComSpec, or SHELL', () => {
  it.each(CALL_SITES)('%s reads those variables only through windows-system-root', (specifier) => {
    const text = readModuleSource(__dirname, specifier).text
    expect(rawEnvHits(text)).toEqual([])
    expect(text).toContain('/windows-system-root')
    expect(stripComments(text)).not.toMatch(/shell:\s*true/)
  })

  it('wires each tool through the validated helper', () => {
    const win = readModuleSource(__dirname, './win-security').text
    const cli = readModuleSource(__dirname, './cli').text
    const desktop = readModuleSource(__dirname, './desktop-adapters').text
    const graph = readModuleSource(__dirname, './graphify').text
    const node = readModuleSource(__dirname, './managed-node').text
    const tts = readModuleSource(__dirname, './features/spoken-replies/tts-adapter').text
    const helper = readModuleSource(__dirname, './windows-system-root').text
    expect(win).toContain("system32Path('icacls.exe')")
    expect(win).toContain(String.raw`system32Path('WindowsPowerShell\\v1.0\\powershell.exe')`)
    expect(cli).toContain("system32Path('taskkill.exe')")
    expect(cli).toContain("system32Path('where.exe')")
    expect(cli).toContain('resolveComSpec(')
    expect(cli).toContain('resolveLoginShell(')
    expect(desktop).toContain("system32Path('explorer.exe')")
    expect(desktop).toContain("system32Path('notepad.exe')")
    expect(graph).toContain("system32Path('where.exe')")
    expect(node).toContain("system32Path('tar.exe')")
    expect(tts).toContain('system32Path(')
    expect(helper).toContain('resolveWindowsSystemRootForHost')
    expect(helper).toContain('userInfo')
    expect(stripComments(helper)).not.toMatch(/\bhomedir\s*\(/)
    expect(helper).toContain('ComSpec')
    expect(helper).toContain('SHELL')
    expect(helper).toContain('/etc/shells')
  })
})
