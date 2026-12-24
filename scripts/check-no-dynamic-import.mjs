#!/usr/bin/env node
/**
 * Guard: bans runtime dynamic import() in src/main.
 *
 * The main process is bytecode-compiled (electron-vite bytecodePlugin → out/main/index.jsc). V8 bytecode
 * has no dynamic-import host callback, so any runtime import() throws "A dynamic import callback was not
 * specified." at runtime. That is invisible in `npm run dev` (runs source) and fatal in the built app.
 * Use a static top-level import instead. Type-only positions are erased before bytecode and are not
 * flagged: `typeof import('x')`, `: import('x').T`, `<import('x').T>`, and `type T = import('x').T`.
 * Comments and string literals are not flagged either.
 */
import { readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..')
const MAIN = join(ROOT, 'src', 'main')
const RUNTIME_PROPS = new Set(['then', 'catch', 'finally'])
const TYPE_WORDS = new Set(['typeof', 'satisfies', 'keyof', 'as', 'implements'])

/** Recursively collect .ts files under dir, skipping test files. */
function collect(dir) {
  const out = []
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) out.push(...collect(p))
    else if (name.endsWith('.ts') && !name.endsWith('.test.ts')) out.push(p)
  }
  return out
}

function blankKeepBreaks(chars, i) {
  if (chars[i] !== '\n' && chars[i] !== '\r') chars[i] = ' '
}

function maskQuoted(chars, i, quote) {
  chars[i] = ' '
  i++
  while (i < chars.length) {
    const c = chars[i]
    if (c === '\\') {
      chars[i] = ' '
      i++
      if (i < chars.length) {
        blankKeepBreaks(chars, i)
        i++
      }
      continue
    }
    if (c === quote) {
      chars[i] = ' '
      return i + 1
    }
    if (c === '\n' && quote !== '`') return i
    blankKeepBreaks(chars, i)
    i++
  }
  return i
}

function maskCodeUntilBrace(chars, i) {
  let depth = 1
  while (i < chars.length && depth > 0) {
    const c = chars[i]
    const next = chars[i + 1]
    if (c === '/' && next === '/') {
      chars[i] = ' '
      chars[i + 1] = ' '
      i += 2
      while (i < chars.length && chars[i] !== '\n') {
        blankKeepBreaks(chars, i)
        i++
      }
      continue
    }
    if (c === '/' && next === '*') {
      chars[i] = ' '
      chars[i + 1] = ' '
      i += 2
      while (i < chars.length && !(chars[i] === '*' && chars[i + 1] === '/')) {
        blankKeepBreaks(chars, i)
        i++
      }
      if (i < chars.length) {
        chars[i] = ' '
        chars[i + 1] = ' '
        i += 2
      }
      continue
    }
    if (c === '"' || c === "'") {
      i = maskQuoted(chars, i, c)
      continue
    }
    if (c === '`') {
      i = maskTemplate(chars, i)
      continue
    }
    if (c === '{') depth++
    else if (c === '}') {
      depth--
      if (depth === 0) {
        chars[i] = ' '
        return i + 1
      }
    }
    i++
  }
  return i
}

function maskTemplate(chars, i) {
  chars[i] = ' '
  i++
  while (i < chars.length) {
    const c = chars[i]
    if (c === '\\') {
      chars[i] = ' '
      i++
      if (i < chars.length) {
        blankKeepBreaks(chars, i)
        i++
      }
      continue
    }
    if (c === '`') {
      chars[i] = ' '
      return i + 1
    }
    if (c === '$' && chars[i + 1] === '{') {
      chars[i] = ' '
      chars[i + 1] = ' '
      i += 2
      i = maskCodeUntilBrace(chars, i)
      continue
    }
    blankKeepBreaks(chars, i)
    i++
  }
  return i
}

/** Same length as source. Comments and string contents become spaces; newlines stay. */
function maskCommentsAndStrings(source) {
  const chars = [...source]
  let i = 0
  while (i < chars.length) {
    const c = chars[i]
    const next = chars[i + 1]
    if (c === '/' && next === '/') {
      chars[i] = ' '
      chars[i + 1] = ' '
      i += 2
      while (i < chars.length && chars[i] !== '\n') {
        blankKeepBreaks(chars, i)
        i++
      }
      continue
    }
    if (c === '/' && next === '*') {
      chars[i] = ' '
      chars[i + 1] = ' '
      i += 2
      while (i < chars.length && !(chars[i] === '*' && chars[i + 1] === '/')) {
        blankKeepBreaks(chars, i)
        i++
      }
      if (i < chars.length) {
        chars[i] = ' '
        chars[i + 1] = ' '
        i += 2
      }
      continue
    }
    if (c === '"' || c === "'") {
      i = maskQuoted(chars, i, c)
      continue
    }
    if (c === '`') {
      i = maskTemplate(chars, i)
      continue
    }
    i++
  }
  return chars.join('')
}

function previousSignificant(masked, index) {
  let i = index - 1
  while (i >= 0 && /\s/.test(masked[i])) i--
  if (i < 0) return { kind: 'start', text: '', at: -1 }
  const c = masked[i]
  if (c === '>' && masked[i - 1] === '=') return { kind: 'punct', text: '=>', at: i - 1 }
  if (c === ':' && masked[i - 1] === '?') return { kind: 'punct', text: '?:', at: i - 1 }
  if ('<>=|&?:.,()[]{}'.includes(c)) return { kind: 'punct', text: c, at: i }
  if (/[A-Za-z0-9_$]/.test(c)) {
    let start = i
    while (start > 0 && /[A-Za-z0-9_$]/.test(masked[start - 1])) start--
    return { kind: 'word', text: masked.slice(start, i + 1), at: start }
  }
  return { kind: 'punct', text: c, at: i }
}

function followingShape(masked, callEnd) {
  let i = callEnd + 1
  while (i < masked.length && /\s/.test(masked[i])) i++
  if (i >= masked.length) return { kind: 'end', name: '', char: '' }
  if (masked[i] === '.') {
    let j = i + 1
    while (j < masked.length && /\s/.test(masked[j])) j++
    let k = j
    while (k < masked.length && /[A-Za-z0-9_$]/.test(masked[k])) k++
    return { kind: 'member', name: masked.slice(j, k), char: '.' }
  }
  return { kind: 'punct', name: '', char: masked[i] }
}

function isTypeMember(follower) {
  return follower.kind === 'member' && follower.name.length > 0 && !RUNTIME_PROPS.has(follower.name)
}

function matchingParen(masked, openAt) {
  let depth = 0
  for (let i = openAt; i < masked.length; i++) {
    if (masked[i] === '(') depth++
    else if (masked[i] === ')') {
      depth--
      if (depth === 0) return i
    }
  }
  return -1
}

function colonIsTernaryElse(masked, colonAt) {
  // `?:` is an optional type marker. A ternary else has an expression between `?` and `:`.
  if (masked[colonAt - 1] === '?') return false
  let depth = 0
  for (let i = colonAt - 1; i >= 0; i--) {
    const c = masked[i]
    if (c === ')' || c === ']' || c === '}') {
      depth++
      continue
    }
    if (c === '(' || c === '[' || c === '{') {
      if (depth === 0) return false
      depth--
      continue
    }
    if (depth > 0) continue
    if (c === ';') return false
    if (c === '?') return true
  }
  return false
}

function colonIsTypeOnly(masked, colonAt, follower) {
  if (!isTypeMember(follower)) return false
  const before = previousSignificant(masked, colonAt)
  if (before.kind === 'punct' && before.text === '?') return true
  if (colonIsTernaryElse(masked, colonAt)) return false
  return true
}

function equalsIsTypeOnly(masked, equalsAt, follower) {
  const name = previousSignificant(masked, equalsAt)
  if (name.kind !== 'word') return false
  const kw = previousSignificant(masked, name.at)
  if (kw.kind === 'word' && kw.text === 'type') return true
  const typedFollower = isTypeMember(follower)
  if (kw.kind === 'word' && kw.text === 'extends' && typedFollower) return true
  if (kw.kind === 'punct' && (kw.text === '<' || kw.text === ',') && typedFollower) return true
  if (
    kw.kind === 'punct' &&
    (kw.text === '<' || kw.text === ',') &&
    follower.kind === 'punct' &&
    '>&|['.includes(follower.char)
  ) {
    return true
  }
  return false
}

function isPlainEquals(masked, i) {
  if (masked[i] !== '=') return false
  const prev = masked[i - 1]
  const next = masked[i + 1]
  if (prev === '=' || next === '=' || prev === '!' || prev === '<' || prev === '>') return false
  if (next === '>') return false
  return true
}

function pipeIsTypeOnly(masked, importAt, follower) {
  if (!isTypeMember(follower)) return false
  let depth = 0
  for (let i = importAt - 1; i >= 0; i--) {
    const c = masked[i]
    if (c === ')' || c === ']' || c === '}') {
      depth++
      continue
    }
    if (c === '(' || c === '[' || c === '{') {
      if (depth === 0) return false
      depth--
      continue
    }
    if (depth > 0) continue
    if (c === ';') return false
    if (c === ':') return !colonIsTernaryElse(masked, i)
    if (isPlainEquals(masked, i)) return equalsIsTypeOnly(masked, i, follower)
  }
  return false
}

function commaInTypeArgs(masked, commaAt) {
  let paren = 0
  let angle = 0
  for (let i = commaAt - 1; i >= 0; i--) {
    const c = masked[i]
    if (c === ')') paren++
    else if (c === '(') {
      if (paren === 0) return false
      paren--
    } else if (c === '>') angle++
    else if (c === '<') {
      if (angle === 0 && paren === 0) return true
      if (angle > 0) angle--
    }
  }
  return false
}

function extendsIsClassValue(masked, extendsAt) {
  const prev = previousSignificant(masked, extendsAt)
  if (prev.kind === 'word' && prev.text === 'class') return true
  if (prev.kind !== 'word') return false
  const kw = previousSignificant(masked, prev.at)
  if (kw.kind === 'word' && kw.text === 'class') return true
  if (kw.kind === 'word' && kw.text === 'default') {
    const before = previousSignificant(masked, kw.at)
    return before.kind === 'word' && before.text === 'class'
  }
  return false
}

function isTypeOnly(masked, importAt, callEnd) {
  const prev = previousSignificant(masked, importAt)
  const follower = callEnd < 0 ? { kind: 'end', name: '', char: '' } : followingShape(masked, callEnd)
  if (prev.kind === 'word' && TYPE_WORDS.has(prev.text)) return true
  if (prev.kind === 'word' && prev.text === 'extends') return !extendsIsClassValue(masked, prev.at)
  if (prev.kind === 'punct' && (prev.text === ':' || prev.text === '?:')) {
    const colonAt = prev.text === '?:' ? prev.at + 1 : prev.at
    return colonIsTypeOnly(masked, colonAt, follower)
  }
  if (prev.kind === 'punct' && prev.text === '=') return equalsIsTypeOnly(masked, prev.at, follower)
  if (prev.kind === 'punct' && prev.text === '<') return isTypeMember(follower)
  if (prev.kind === 'punct' && prev.text === ',') return isTypeMember(follower) && commaInTypeArgs(masked, prev.at)
  if (prev.kind === 'punct' && (prev.text === '|' || prev.text === '&')) {
    return pipeIsTypeOnly(masked, importAt, follower)
  }
  return false
}

function lineAndText(source, offset) {
  let line = 1
  for (let i = 0; i < offset; i++) if (source[i] === '\n') line++
  const start = source.lastIndexOf('\n', Math.max(0, offset - 1)) + 1
  const end = source.indexOf('\n', offset)
  const text = source.slice(start, end === -1 ? source.length : end).trim()
  return { line, text }
}

/** Runtime dynamic import() calls. Type positions, comments, and strings are omitted. */
export function runtimeDynamicImportHits(source) {
  // Exact fast-path: masking comments only turns comments into spaces, so an `import(` can only
  // appear after masking if `import` is followed by `(`, `/*`, or `//` in the raw source.
  if (!/(?:^|[^\w.$])import\s*(?:\(|\/[/*])/.test(source)) return []
  const masked = maskCommentsAndStrings(source)
  const hits = []
  const re = /(?:^|[^\w.$])import\s*\(/g
  let match = re.exec(masked)
  while (match) {
    const importAt = match[0].startsWith('import') ? match.index : match.index + 1
    const parenAt = masked.indexOf('(', importAt)
    const end = parenAt < 0 ? -1 : matchingParen(masked, parenAt)
    if (!isTypeOnly(masked, importAt, end)) hits.push(lineAndText(source, importAt))
    re.lastIndex = end < 0 ? importAt + 'import'.length : end + 1
    match = re.exec(masked)
  }
  return hits
}

/** The built app is one bundle: a late require of an own file finds nothing there, and a catch around it hides that. */
function ownFileRequireHits(source) {
  const late = /\brequire\(\s*['"]\.{1,2}\//g
  return [...source.matchAll(late)].map((hit) => lineAndText(source, hit.index))
}

function scanText(file, displayRoot, text) {
  return [...runtimeDynamicImportHits(text), ...ownFileRequireHits(text)].map(
    (hit) => `${relative(displayRoot, file)}:${hit.line}: ${hit.text}`
  )
}

/** Violations under a file or directory. Paths are relative to displayRoot. */
export function scanMainTree(target = MAIN, displayRoot = ROOT) {
  const info = statSync(target)
  if (!info.isDirectory()) return scanText(target, displayRoot, readFileSync(target, 'utf8'))
  const violations = []
  for (const file of collect(target)) {
    violations.push(...scanText(file, displayRoot, readFileSync(file, 'utf8')))
  }
  return violations
}

function isDirectRun() {
  const entry = process.argv[1]
  if (!entry) return false
  try {
    const a = realpathSync(fileURLToPath(import.meta.url))
    const b = realpathSync(resolve(entry))
    return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
  } catch {
    return false
  }
}

function main() {
  const explicit = process.argv[2]
  const target = explicit ? resolve(explicit) : MAIN
  let info
  try {
    info = statSync(target)
  } catch {
    console.error('✗ Dynamic import check: path not found.')
    process.exit(1)
  }
  const displayRoot = explicit && !info.isDirectory() ? dirname(target) : explicit ? target : ROOT
  const violations = scanMainTree(target, displayRoot)
  if (violations.length) {
    console.error(
      '✗ Dynamic import() or late require of an own file in src/main: breaks in the built app. Use a static import.\n'
    )
    for (const violation of violations) console.error('  ' + violation)
    console.error('\nSee scripts/check-no-dynamic-import.mjs for why.')
    process.exit(1)
  }
  console.log('✓ No dynamic import() in src/main — bytecode-safe.')
}

if (isDirectRun()) main()
