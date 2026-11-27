import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { readModuleSource } from '../src/test-helpers/module-source'
import { runtimeDynamicImportHits, scanMainTree } from './check-no-dynamic-import.mjs'

const CHECKER = join(__dirname, 'check-no-dynamic-import.mjs')
const templateExpr = 'const s = `' + "${import('x')}" + '`'
const templateStatic = 'const s = `void import(\'x\')`'

function lines(source: string): number[] {
  return runtimeDynamicImportHits(source).map((hit) => hit.line)
}

function runChecker(target?: string): { code: number; output: string } {
  const args = target ? [CHECKER, target] : [CHECKER]
  const result = spawnSync(process.execPath, args, { encoding: 'utf8' })
  return { code: result.status ?? 1, output: `${result.stdout ?? ''}${result.stderr ?? ''}` }
}

describe('runtime dynamic import guard', () => {
  it('flags every runtime import() the bytecode build would execute', () => {
    const flagged = [
      "void import('x')",
      "await import('x')",
      "const load = () => import('x')",
      "return import('x')",
      "const pending = (import('x'))",
      "import('x')",
      "yield import('x')",
      "void import ('x')",
      "void import\n('x')",
      "return\nimport('x')",
      "const p = import('x').then(() => 1)",
      "void import('electron').then(({ BrowserWindow }) => BrowserWindow, () => undefined)",
      "void import/*c*/('x')",
      'cond ? import(\'x\') : 0',
      'cond ? 0 : import(\'x\')',
      "cond ? 0 : import('x').then(() => 0)",
      "a < import('x') && b",
      "foo(import('a'), import('b'))",
      "const flags = ready | import('x')",
      "const flags = ready | import('x').BrowserWindow",
      "a ? b : c | import('x').T",
      "const p = import('x')",
      "void import('x')\r\n",
      'void import(',
      "class A extends import('x').B {}",
      'export default class extends import(\'x\').B {}',
      templateExpr,
      "await import('a'); void import('b')",
      "void import('a'); return import('b')"
    ]
    for (const source of flagged) expect(lines(source), source).not.toEqual([])
    expect(runtimeDynamicImportHits("  void import('x')\n")).toEqual([{ line: 1, text: "void import('x')" }])
    expect(lines("const a = 1\nvoid import('x')\n// void import('y')\n")).toEqual([2])
    expect(lines("void import('a')\nreturn import('b')")).toEqual([1, 2])
    expect(lines("foo(import('a'), import('b'))")).toEqual([1, 1])
  })

  it('does not flag type positions, comments, or strings', () => {
    const clean = [
      "type T = typeof import('x')",
      "function f(a: import('x').T): void { return 1 }",
      "type U = Box<import('x').T>",
      "type V = Box<import('x').T, import('y').U>",
      "function msal(): typeof import('@azure/msal-node') { return null }",
      "return require('@azure/msal-node') as typeof import('@azure/msal-node')",
      "type Log = Pick<typeof import('./logger').mainLog, 'warn' | 'error'>",
      "export type Options = {\n  client: import('./broker-client').SpeechBrokerClient\n}",
      "private sockets = new Set<import('node:net').Socket>()",
      "function hardStop(reason: import('@shared/input-session').InputSessionStopReason): void {}",
      'execute?: typeof import(\'./desktop-adapters\').executeDesktopAction',
      "finishAfterRotation: import('../../shared/cloud-speech').CloudSpeechFinishRequest | null",
      "return async (request: unknown, operation?: import('./broker').Op) => request",
      "const row = input as { lines: import('@shared/transcript-line').TranscriptLine[] }",
      'export async function recall(): Promise<Result<import(\'./contract\').Record[]>> { return [] }',
      "type T = import('x').T",
      "export type T = import('x').A | import('y').B",
      "let a: A | import('x').T",
      "let a: A & import('x').T",
      "function f(): A | import('x').T { return null }",
      "function f(a?: A | import('x').T): void {}",
      "interface A extends import('x').B {}",
      "function f(a?: import('x').T): void {}",
      'function f(a? : import(\'x\').T): void {}',
      "type W = Foo<T extends object = import('x').T>",
      "const value = 1 satisfies import('x').T",
      "// void import('x')",
      "/* await import('x') */",
      "/**\n * return import('x')\n * (import('x'))\n */\nconst n = 1",
      "const n = 1 // => import('x')",
      "const n = 1 /* void import('x') */",
      'const s = "void import(\'x\')"',
      'const s = "= import(\'x\')"',
      templateStatic,
      'const meta = import.meta.url',
      "call(obj.import('x'))",
      "call(myimport('x'))",
      "import?.('x')",
      "/* void import('x')",
      '// NOT `await import()`: bytecode-compiled and dynamic import',
      '// bytecodePlugin); dynamic import() throws under bytecode',
      '// require, not import(): bytecode-safe.',
      '/** Lazy accessor. NOT `await import()`: bytecode-compiled,',
      '/** deleteMeeting for a cancelled import (BRAIN-S1): derived data goes with it. */',
      '// An engine choice must never fail an import (T14 guardrail).',
      "const a = 1\n",
      ''
    ]
    for (const source of clean) expect(runtimeDynamicImportHits(source), source).toEqual([])
  })

  it('flags only the runtime call when a type import shares the line', () => {
    const mixed = "function f(a: import('m').T): void { return import('m') }"
    const hits = runtimeDynamicImportHits(mixed)
    expect(hits).toHaveLength(1)
    expect(hits[0]?.text).toContain("return import('m')")
    const assigned = "const x: import('m').T = void import('m')"
    expect(runtimeDynamicImportHits(assigned)).toHaveLength(1)
    expect(runtimeDynamicImportHits(assigned)[0]?.text).toContain("void import('m')")
  })

  it('the CLI flags a tree, skips tests, and rejects a missing path', () => {
    const root = mkdtempSync(join(tmpdir(), 'dyn-import-'))
    try {
      writeFileSync(join(root, 'bad.ts'), "void import('x')\n")
      mkdirSync(join(root, 'nested'))
      writeFileSync(join(root, 'nested', 'also.ts'), "return import('y')\n")
      writeFileSync(join(root, 'skipped.test.ts'), "await import('z')\n")
      writeFileSync(join(root, 'safe.ts'), "type T = typeof import('x')\nfunction f(a: import('x').T): void {}\n")
      const scanned = scanMainTree(root, root)
      expect(scanned.some((line) => line.startsWith('bad.ts:1:'))).toBe(true)
      expect(scanned.some((line) => line.includes('also.ts:1:'))).toBe(true)
      expect(scanned.some((line) => line.includes('skipped.test.ts'))).toBe(false)
      expect(scanned.some((line) => line.includes('safe.ts'))).toBe(false)
      const run = runChecker(root)
      expect(run.code).toBe(1)
      expect(run.output).toContain('Dynamic import()')
      expect(run.output).toContain('bad.ts:1:')
      expect(run.output).toContain('also.ts:1:')
      expect(run.output).not.toContain('skipped.test.ts')
      const missing = runChecker(join(root, 'no-such-dir'))
      expect(missing.code).toBe(1)
      expect(missing.output).toContain('path not found')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('the CLI names the file when the path is one file', () => {
    const root = mkdtempSync(join(tmpdir(), 'dyn-import-'))
    const name = 'one.ts'
    const file = join(root, name)
    try {
      writeFileSync(file, "void import('x')\n")
      const run = runChecker(file)
      expect(run.code).toBe(1)
      expect(run.output).toContain(`${name}:1:`)
      expect(run.output).not.toMatch(/^\s*:1:/m)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('src/main has no runtime dynamic import', () => {
    const notice = readModuleSource(__dirname, '../src/main/teams-meeting-notice').text
    expect(notice).toContain("import { BrowserWindow } from 'electron'")
    expect(notice).not.toContain("import('electron').then")
    expect(scanMainTree()).toEqual([])
    const run = runChecker()
    expect(run.code).toBe(0)
    expect(run.output).toContain('bytecode-safe')
  })
})
