#!/usr/bin/env node
/**
 * Guard: bans runtime dynamic `import()` in src/main.
 *
 * The main process is bytecode-compiled (electron-vite bytecodePlugin → out/main/index.jsc). V8 bytecode
 * has no dynamic-import host callback, so any dynamic import() throws "A dynamic import callback was not
 * specified." at runtime — invisible in `npm run dev` (runs source), fatal in the built app. This has
 * bitten Dust/Spotlight Ref, the recap summary, SSO sign-in, and the MCP connectors. `void import(`,
 * `return import(` and `=> import(` are calls too. Use a static top-level import (our deps ship CJS).
 * Type-only `typeof import(`, `: import(` and `<import(` are erased and are not flagged. Comments are not.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..')
const MAIN = join(ROOT, 'src', 'main')
const RUNTIME_IMPORT = /(^|[^\w.$])import\s*\(/

/** Recursively collect .ts files under src/main, skipping test files. */
function collect(dir) {
  const out = []
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) out.push(...collect(p))
    else if (name.endsWith('.ts') && !name.endsWith('.test.ts')) out.push(p)
  }
  return out
}

/** @param {string} line @param {number} start @returns {number} Index just after the quoted span. */
function skipQuoted(line, start) {
  const quote = line[start]
  let i = start + 1
  while (i < line.length) {
    if (line[i] === '\\') {
      i += 2
      continue
    }
    if (line[i] === quote) return i + 1
    i += 1
  }
  return i
}

/** Template text is not code. `${ ... }` is, including a nested template. */
function readTemplate(line, start) {
  let code = ''
  let i = start + 1
  while (i < line.length) {
    if (line[i] === '\\') {
      i += 2
      continue
    }
    if (line[i] === '`') return { code, next: i + 1 }
    if (line[i] === '$' && line[i + 1] === '{') {
      const inner = readInterpolation(line, i + 2)
      code += inner.code
      i = inner.next
      continue
    }
    i += 1
  }
  return { code, next: i }
}

/** @param {string} line @param {number} start Index just after `${`. */
function readInterpolation(line, start) {
  let code = ''
  let i = start
  let depth = 1
  while (i < line.length && depth > 0) {
    if (line.startsWith('/*', i)) {
      const end = line.indexOf('*/', i + 2)
      i = end === -1 ? line.length : end + 2
      code += ' '
      continue
    }
    if (line.startsWith('//', i)) break
    const ch = line[i]
    if (ch === '"' || ch === "'") {
      i = skipQuoted(line, i)
      code += ' '
      continue
    }
    if (ch === '`') {
      const nested = readTemplate(line, i)
      code += nested.code
      i = nested.next
      continue
    }
    if (ch === '{') depth += 1
    if (ch === '}') {
      depth -= 1
      if (depth === 0) return { code, next: i + 1 }
    }
    code += ch
    i += 1
  }
  return { code, next: i }
}

/**
 * Code of one line, with comments and string text removed. Block-comment state carries to the next line.
 * @param {string} line
 * @param {boolean} inBlock
 * @returns {{ code: string, inBlock: boolean }}
 */
function executableSource(line, inBlock) {
  let code = ''
  let i = 0
  while (i < line.length) {
    if (inBlock) {
      if (line.startsWith('*/', i)) {
        inBlock = false
        code += ' '
        i += 2
      } else {
        i += 1
      }
      continue
    }
    if (line.startsWith('/*', i)) {
      inBlock = true
      i += 2
      continue
    }
    if (line.startsWith('//', i)) break
    const ch = line[i]
    if (ch === '"' || ch === "'") {
      i = skipQuoted(line, i)
      code += ' '
      continue
    }
    if (ch === '`') {
      const templ = readTemplate(line, i)
      code += templ.code
      i = templ.next
      continue
    }
    code += ch
    i += 1
  }
  return { code, inBlock }
}

/** Type-only import() forms are erased. A value call, including one after `void` or `return`, stays. */
function stripTypeImports(code) {
  return code
    .replace(/\btypeof\s+import\s*\(/g, 'typeof (')
    .replace(/:\s*import\s*\(/g, ': (')
    .replace(/<\s*import\s*\(/g, '< (')
}

/**
 * @param {string} line
 * @param {boolean} [inBlock]
 * @returns {{ flag: boolean, inBlock: boolean }}
 */
export function classifyDynamicImportLine(line, inBlock = false) {
  const masked = executableSource(line, inBlock)
  return { flag: RUNTIME_IMPORT.test(stripTypeImports(masked.code)), inBlock: masked.inBlock }
}

/** @param {string} line @returns {boolean} */
export function lineHasRuntimeDynamicImport(line) {
  return classifyDynamicImportLine(line, false).flag
}

/** @param {string} source @returns {number[]} 1-based line numbers that contain a runtime import(). */
export function runtimeDynamicImportLines(source) {
  const hits = []
  let inBlock = false
  const lines = source.split('\n')
  for (let i = 0; i < lines.length; i += 1) {
    const result = classifyDynamicImportLine(lines[i], inBlock)
    inBlock = result.inBlock
    if (result.flag) hits.push(i + 1)
  }
  return hits
}

/** @param {string} [mainDir] @returns {string[]} `path:line: code` hits under src/main. */
export function scanMainDynamicImports(mainDir = MAIN) {
  const violations = []
  for (const file of collect(mainDir)) {
    const text = readFileSync(file, 'utf8')
    const lines = text.split('\n')
    for (const lineNo of runtimeDynamicImportLines(text)) {
      violations.push(`${relative(ROOT, file)}:${lineNo}: ${lines[lineNo - 1].trim()}`)
    }
  }
  return violations
}

function main() {
  const violations = scanMainDynamicImports()
  if (violations.length) {
    console.error('✗ Dynamic import() found in src/main — breaks under the bytecode build. Use a static import.\n')
    for (const hit of violations) console.error('  ' + hit)
    console.error('\nSee scripts/check-no-dynamic-import.mjs for why.')
    process.exit(1)
  }
  console.log('✓ No dynamic import() in src/main — bytecode-safe.')
}

const invokedPath = process.argv[1] ? pathToFileURL(resolve(process.argv[1])).href : ''
if (import.meta.url === invokedPath) main()
