import { readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { readModuleSource } from '../test-helpers/module-source'

// The batch-D-8 exception in intelligence.ts is gone: that call now settles. No bare void remains.

interface OpenSite {
  file: string
  line: number
}

function productionSources(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) {
      out.push(...productionSources(path))
      continue
    }
    if (!entry.isFile() || !entry.name.endsWith('.ts')) continue
    if (entry.name.endsWith('.test.ts') || entry.name.endsWith('.d.ts')) continue
    out.push(path)
  }
  return out
}

function specifierFor(file: string): string {
  const rel = relative(__dirname, file).replace(/\\/g, '/').replace(/\.ts$/, '')
  return rel.startsWith('.') ? rel : `./${rel}`
}

function unwrap(expression: ts.Expression): ts.Expression {
  let current = expression
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isSatisfiesExpression(current) ||
    ts.isNonNullExpression(current)
  ) {
    current = current.expression
  }
  return current
}

function isShellOpenCallee(callee: ts.Expression): boolean {
  const access = unwrap(callee)
  if (!ts.isPropertyAccessExpression(access) || access.name.text !== 'openExternal') return false
  const object = unwrap(access.expression)
  return ts.isIdentifier(object) && object.text === 'shell'
}

/** The `shell.openExternal(...)` call this void actually fires, ignoring callbacks nested in its arguments. */
function rootShellOpen(expression: ts.Expression): ts.CallExpression | null {
  const inner = unwrap(expression)
  if (!ts.isCallExpression(inner)) return null
  const callee = unwrap(inner.expression)
  if (isShellOpenCallee(callee)) return inner
  if (ts.isPropertyAccessExpression(callee)) return rootShellOpen(callee.expression)
  return null
}

/** True when `.catch(...)` is attached to the voided call, so a rejection cannot become unhandled. */
function catchSettles(expression: ts.Expression): boolean {
  const inner = unwrap(expression)
  if (!ts.isCallExpression(inner)) return false
  const callee = unwrap(inner.expression)
  if (!ts.isPropertyAccessExpression(callee)) return false
  if (callee.name.text === 'catch') return true
  return catchSettles(callee.expression)
}

/** Bare `void shell.openExternal(...)` whose rejection is not caught on that call. */
function bareVoidOpens(text: string, fileName: string): number[] {
  const source = text.replace(/\r\n/g, '\n')
  const sourceFile = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  const lines: number[] = []
  const visit = (node: ts.Node): void => {
    if (ts.isVoidExpression(node)) {
      const open = rootShellOpen(node.expression)
      if (open && !catchSettles(node.expression)) {
        lines.push(sourceFile.getLineAndCharacterOfPosition(open.getStart(sourceFile)).line + 1)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(sourceFile)
  return lines
}

function openSites(): OpenSite[] {
  const bare: OpenSite[] = []
  for (const file of productionSources(__dirname)) {
    const { path, text } = readModuleSource(__dirname, specifierFor(file))
    const rel = relative(__dirname, path).replace(/\\/g, '/')
    for (const line of bareVoidOpens(text, path)) bare.push({ file: rel, line })
  }
  return bare
}

describe('shell.openExternal rejections settle', () => {
  it(
    'leaves no bare void shell.openExternal in main',
    () => {
      expect(openSites()).toEqual([])
    },
    120_000
  )
})
