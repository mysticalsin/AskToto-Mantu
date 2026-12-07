#!/usr/bin/env node
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = resolve(fileURLToPath(new URL('../..', import.meta.url)))
const DEFAULT_OUTPUT_DIR = 'out/refactor/verify-move'

export function normalizeImportPaths(source) {
  return source
    .replace(/(\bimport\s*\(\s*)(['"])([^'"]+)(\2\s*\))/g, '$1$2__IMPORT_PATH__$4')
    .replace(/(\bimport\s*)(['"])([^'"]+)(\2)/g, '$1$2__IMPORT_PATH__$4')
    .replace(/(\bexport\s+[\s\S]*?\bfrom\s*)(['"])([^'"]+)(\2)/g, '$1$2__IMPORT_PATH__$4')
    .replace(/(\bimport\s+[\s\S]*?\bfrom\s*)(['"])([^'"]+)(\2)/g, '$1$2__IMPORT_PATH__$4')
    .replace(/(\brequire\s*\(\s*)(['"])([^'"]+)(\2\s*\))/g, '$1$2__IMPORT_PATH__$4')
}

export function tokenMultiset(source) {
  return tokenMultisetFromTokens(normalizedTokenSequence(source))
}

export function normalizedTokenSequence(source) {
  const normalized = stripComments(normalizeImportPaths(source))
  return [...normalized.matchAll(tokenPattern())].map(([token]) => token)
}

function tokenMultisetFromTokens(tokens) {
  const counts = new Map()
  for (const token of tokens) {
    counts.set(token, (counts.get(token) ?? 0) + 1)
  }
  return counts
}

export function compareMultisets(left, right) {
  const problems = []
  const keys = [...new Set([...left.keys(), ...right.keys()])].sort()
  for (const key of keys) {
    const removed = left.get(key) ?? 0
    const added = right.get(key) ?? 0
    if (removed !== added) problems.push({ token: key, removed, added })
  }
  return problems
}

export function parseNameStatus(output) {
  if (output.trim() === '') return []
  const fields = output.split('\0')
  if (fields.at(-1) === '') fields.pop()
  const entries = []
  for (let index = 0; index < fields.length;) {
    const status = fields[index++]
    const code = status[0]
    if (code === 'R' || code === 'C') {
      entries.push({ status, code, oldPath: fields[index++], newPath: fields[index++] })
    } else {
      entries.push({ status, code, path: fields[index++] })
    }
  }
  return entries
}

export function verifyPureMove({ entries, readAtRevision }) {
  const removed = new Map()
  const added = new Map()
  const removedFiles = []
  const addedFiles = []
  const modifiedProblems = []
  const modifiedPaths = []
  const unsupported = []

  const addTokens = (target, tokens) => {
    for (const [token, count] of tokenMultisetFromTokens(tokens)) {
      target.set(token, (target.get(token) ?? 0) + count)
    }
  }

  const recordRemoved = (path, source) => {
    const tokens = normalizedTokenSequence(source)
    removedFiles.push({ path, tokens })
    addTokens(removed, tokens)
    return tokens
  }

  const recordAdded = (path, source) => {
    const tokens = normalizedTokenSequence(source)
    addedFiles.push({ path, tokens })
    addTokens(added, tokens)
    return tokens
  }

  for (const entry of entries) {
    if (entry.code === 'A') {
      recordAdded(entry.path, readAtRevision('head', entry.path))
    } else if (entry.code === 'D') {
      recordRemoved(entry.path, readAtRevision('base', entry.path))
    } else if (entry.code === 'R') {
      recordRemoved(entry.oldPath, readAtRevision('base', entry.oldPath))
      recordAdded(entry.newPath, readAtRevision('head', entry.newPath))
    } else if (entry.code === 'M') {
      modifiedPaths.push(entry.path)
    } else {
      unsupported.push(entry.status)
    }
  }

  const { pairs, orderProblems } = matchMoves(removedFiles, addedFiles)
  for (const path of modifiedPaths) {
    const before = normalizeImportPaths(readAtRevision('base', path))
    const after = normalizeImportPaths(readAtRevision('head', path))
    if (before !== after && rewriteMovedPathLiterals(before, pairs) !== after) modifiedProblems.push(path)
  }

  const tokenProblems = compareMultisets(removed, added)
  return {
    ok: modifiedProblems.length === 0 && orderProblems.length === 0 && unsupported.length === 0 && tokenProblems.length === 0,
    modifiedProblems,
    orderProblems,
    unsupported,
    tokenProblems
  }
}

// Pairs each removed file with an added file holding the same token sequence. A same-multiset, different-order
// file is an order problem, and a removal with no counterpart is one with addedPath null.
function matchMoves(removedFiles, addedFiles) {
  const pairs = []
  const orderProblems = []
  const usedAddedIndexes = new Set()
  const addedByLength = new Map()
  for (let index = 0; index < addedFiles.length; index += 1) {
    const len = addedFiles[index].tokens.length
    let bucket = addedByLength.get(len)
    if (!bucket) {
      bucket = []
      addedByLength.set(len, bucket)
    }
    bucket.push(index)
  }
  const multisetCache = new WeakMap()
  const cachedMultiset = (tokens) => {
    let map = multisetCache.get(tokens)
    if (!map) {
      map = tokenMultisetFromTokens(tokens)
      multisetCache.set(tokens, map)
    }
    return map
  }
  const sameCachedMultiset = (leftTokens, rightTokens) => {
    if (leftTokens.length !== rightTokens.length) return false
    const left = cachedMultiset(leftTokens)
    const right = cachedMultiset(rightTokens)
    if (left.size !== right.size) return false
    for (const [token, count] of left) {
      if (right.get(token) !== count) return false
    }
    return true
  }
  for (const removedFile of removedFiles) {
    const candidates = addedByLength.get(removedFile.tokens.length) ?? []
    const exactIndex = candidates.find((index) => {
      return !usedAddedIndexes.has(index) && sameTokenSequence(removedFile.tokens, addedFiles[index].tokens)
    })
    if (exactIndex !== undefined) {
      usedAddedIndexes.add(exactIndex)
      pairs.push({ oldPath: removedFile.path, newPath: addedFiles[exactIndex].path, tokens: removedFile.tokens.length })
      continue
    }

    const reorderedIndex = candidates.find((index) => {
      return !usedAddedIndexes.has(index) && sameCachedMultiset(removedFile.tokens, addedFiles[index].tokens)
    })
    if (reorderedIndex !== undefined) {
      usedAddedIndexes.add(reorderedIndex)
      orderProblems.push({ removedPath: removedFile.path, addedPath: addedFiles[reorderedIndex].path })
      continue
    }

    orderProblems.push({ removedPath: removedFile.path, addedPath: null })
  }
  return { pairs, orderProblems }
}

// Files the diff relocated unchanged (modulo import paths and comments) with their token counts. check-pr-kind
// uses it so a behaviour-change PR cannot carry a large move past the pure-move gate.
export function findMovedFiles({ entries, readAtRevision }) {
  const removedFiles = []
  const addedFiles = []
  const tokensOf = (side, path) => normalizedTokenSequence(readAtRevision(side, path))
  for (const entry of entries) {
    if (entry.code === 'A') addedFiles.push({ path: entry.path, tokens: tokensOf('head', entry.path) })
    else if (entry.code === 'D') removedFiles.push({ path: entry.path, tokens: tokensOf('base', entry.path) })
    else if (entry.code === 'R') {
      removedFiles.push({ path: entry.oldPath, tokens: tokensOf('base', entry.oldPath) })
      addedFiles.push({ path: entry.newPath, tokens: tokensOf('head', entry.newPath) })
    }
  }
  return matchMoves(removedFiles, addedFiles).pairs
}

// Tests name source paths as string literals. Rewriting exactly a moved file's old path literal (with or without
// its extension) to its new path is the only literal change a pure move may make to a modified file.
export function rewriteMovedPathLiterals(source, pairs) {
  let rewritten = source
  for (const { oldPath, newPath } of pairs) {
    for (const [from, to] of [[oldPath, newPath], [stripExtension(oldPath), stripExtension(newPath)]]) {
      for (const quote of ['"', "'", '`']) {
        rewritten = rewritten.split(`${quote}${from}${quote}`).join(`${quote}${to}${quote}`)
      }
    }
  }
  return rewritten
}

function stripExtension(path) {
  return path.replace(/\.[cm]?[jt]sx?$/, '')
}

function sameTokenSequence(left, right) {
  return left.length === right.length && left.every((token, index) => token === right[index])
}

function sameTokenMultiset(left, right) {
  return compareMultisets(tokenMultisetFromTokens(left), tokenMultisetFromTokens(right)).length === 0
}

function tokenPattern() {
  return /[A-Za-z_$][\w$]*|\d+(?:\.\d+)?|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|=>|===|!==|==|!=|<=|>=|\+\+|--|&&|\|\||[{}()[\].,;:?+\-*/%<>=!&|^~]/g
}

function stripComments(source) {
  let output = ''
  let index = 0
  let state = 'code'
  while (index < source.length) {
    const char = source[index]
    const next = source[index + 1]
    if (state === 'code' && char === '/' && next === '/') {
      state = 'line'
      index += 2
    } else if (state === 'code' && char === '/' && next === '*') {
      state = 'block'
      index += 2
    } else if (state === 'code' && (char === '"' || char === "'" || char === '`')) {
      output += char
      state = char
      index += 1
    } else if (state === 'code' && char === '/' && startsRegexLiteral(output)) {
      const end = regexLiteralEnd(source, index)
      output += source.slice(index, end)
      index = end
    } else if (state === 'line' && char === '\n') {
      output += char
      state = 'code'
      index += 1
    } else if (state === 'block' && char === '*' && next === '/') {
      state = 'code'
      index += 2
    } else if ((state === '"' || state === "'" || state === '`') && char === '\\') {
      output += char
      if (next !== undefined) output += next
      index += next === undefined ? 1 : 2
    } else if ((state === '"' || state === "'" || state === '`') && char === state) {
      output += char
      state = 'code'
      index += 1
    } else if (state === 'code') {
      output += char
      index += 1
    } else if (state === '"' || state === "'" || state === '`') {
      output += char
      index += 1
    } else {
      index += 1
    }
  }
  return output
}

// A slash starts a regex literal (not a division) unless the last code token can end an operand.
function startsRegexLiteral(output) {
  const before = output.trimEnd()
  if (before === '') return true
  if (/[)\]}\w$]$/.test(before)) {
    return /(?:^|[^\w$.])(?:return|typeof|case|delete|void|throw|in|of|instanceof|yield|await)$/.test(before)
  }
  return true
}

// Index just past the regex literal (body and flags) starting at `start`; an unterminated one ends at its line.
function regexLiteralEnd(source, start) {
  let index = start + 1
  let inClass = false
  while (index < source.length && source[index] !== '\n') {
    const char = source[index]
    if (char === '\\') {
      index += 2
    } else if (char === '[') {
      inClass = true
      index += 1
    } else if (char === ']') {
      inClass = false
      index += 1
    } else if (char === '/' && !inClass) {
      index += 1
      while (/[a-z]/i.test(source[index] ?? '')) index += 1
      return index
    } else {
      index += 1
    }
  }
  return Math.min(index, source.length)
}

function git(args, options = {}) {
  return execFileSync('git', args, { cwd: repoRoot, encoding: 'utf8', ...options })
}

function usageError(message) {
  console.error(`verify-move: ${message}`)
  console.error('usage: node scripts/refactor/verify-move.mjs --base <rev> --head <rev> [--output-dir <dir>]')
  process.exit(2)
}

function parseArgs(argv) {
  const args = { outputDir: DEFAULT_OUTPUT_DIR }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--base') args.base = argv[++index]
    else if (arg === '--head') args.head = argv[++index]
    else if (arg === '--output-dir') args.outputDir = argv[++index]
    else usageError(`unknown argument ${arg}`)
  }
  if (!args.base) usageError('--base is required')
  if (!args.head) usageError('--head is required')
  return args
}

function runCli() {
  const args = parseArgs(process.argv.slice(2))
  const diff = git(['diff', '--name-status', '--find-renames=50%', '-z', args.base, args.head])
  const entries = parseNameStatus(diff)
  const result = verifyPureMove({
    entries,
    readAtRevision: (side, path) => git(['show', `${side === 'base' ? args.base : args.head}:${path}`])
  })
  const outputDir = resolve(repoRoot, args.outputDir)
  mkdirSync(outputDir, { recursive: true })
  const report = {
    schema: 1,
    base: args.base,
    head: args.head,
    ok: result.ok,
    changed_paths: entries.length,
    modified_non_import_paths: result.modifiedProblems,
    token_order_differences: result.orderProblems,
    unsupported_statuses: result.unsupported,
    token_differences: result.tokenProblems.slice(0, 100)
  }
  writeFileSync(join(outputDir, 'verify-move.json'), `${JSON.stringify(report, null, 2)}\n`)

  const displayPath = relative(repoRoot, join(outputDir, 'verify-move.json'))
  if (!result.ok) {
    console.error(`Pure-move verification failed; report written to ${displayPath}`)
    if (result.modifiedProblems.length > 0) {
      console.error(`Modified files with non-import changes: ${result.modifiedProblems.join(', ')}`)
    }
    if (result.orderProblems.length > 0) {
      console.error(`Moved files with token-order changes: ${result.orderProblems.length}`)
    }
    if (result.unsupported.length > 0) {
      console.error(`Unsupported diff statuses: ${result.unsupported.join(', ')}`)
    }
    if (result.tokenProblems.length > 0) {
      console.error(`Token multiset differences: ${result.tokenProblems.length}`)
    }
    process.exit(1)
  }
  console.log(`Pure-move verification passed; report written to ${displayPath}`)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) runCli()
