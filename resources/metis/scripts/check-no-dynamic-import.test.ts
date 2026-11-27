import { describe, expect, it } from 'vitest'
import {
  lineHasRuntimeDynamicImport,
  runtimeDynamicImportLines,
  scanMainDynamicImports
} from './check-no-dynamic-import.mjs'

describe('runtime dynamic import() in src/main', () => {
  it.each([
    "import('x')",
    "void import('x')",
    "await import('x')",
    "() => import('x')",
    "return import('x')",
    "(import('x'))",
    "import /* split */ ('x')",
    "const s = `${import('x')}`"
  ])('flags %s', (line) => {
    expect(lineHasRuntimeDynamicImport(line)).toBe(true)
  })

  it.each([
    "typeof import('x')",
    "function f(reason: import('x').T): void {",
    "type T = Pick<import('x').T, 'a'>",
    "private sockets = new Set<import('node:net').Socket>()",
    "operation?: import('./broker').Op",
    "const s = \"void import('x')\"",
    "const s = `void import('x')`",
    'foo.import("x")',
    'const meta = import.meta.url',
    "// void import('x')",
    "const n = 1 // return import('x')",
    "/* await import('x') */ const n = 1"
  ])('ignores %s', (line) => {
    expect(lineHasRuntimeDynamicImport(line)).toBe(false)
  })

  it('ignores import() inside a block comment and still flags the call after it closes', () => {
    const source = ['const a = 1 /*', "void import('x')", "*/ const b = import('y')"].join('\n')
    expect(runtimeDynamicImportLines(source)).toEqual([3])
  })

  it('ignores a continued block comment that mentions import()', () => {
    const source = ['/**', ' * no dynamic import(), which throws under bytecode.', ' */', 'const n = 1'].join('\n')
    expect(runtimeDynamicImportLines(source)).toEqual([])
  })

  it('src/main has no runtime dynamic import()', () => {
    expect(scanMainDynamicImports()).toEqual([])
  })
})
