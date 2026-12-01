import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { BRAIN_GOVERNANCE_IPC } from '@shared/brain-governance-ipc'
import { CALL_TYPE_IPC } from '@shared/call-type-ipc'
import { CONNECTOR_CONFIRM_IPC } from '@shared/connector-confirm'
import { IPC } from '@shared/ipc'
import { PERMISSION_HELPER_IPC } from '@shared/permission-helper'
import { readModuleSource } from '../test-helpers/module-source'

/**
 * MF-52. Sandboxed preloads hard-code channel strings so Rollup does not emit a chunk they share with
 * the main preload (a sandboxed preload cannot require one). Each literal has to equal the shared
 * constant it mirrors. Shared modules are imported with `import type` only.
 */

const CHANNEL = /^[A-Za-z][A-Za-z0-9-]*:[A-Za-z][A-Za-z0-9:-]*$/
const IPC_METHODS = new Set([
  'invoke',
  'send',
  'sendSync',
  'postMessage',
  'on',
  'once',
  'off',
  'removeListener',
  'addListener',
  'removeAllListeners'
])

interface PreloadMirror {
  module: string
  channels: readonly string[]
}

/** Source order, including a second occurrence where the listener is removed. */
const PRELOADS: readonly PreloadMirror[] = [
  {
    module: './intelligence',
    channels: [
      IPC.brainRead,
      IPC.brainStatus,
      IPC.brainBackfill,
      IPC.brainIntelligencePass,
      IPC.brainOkfForceOrganize,
      IPC.brainOkfStatus,
      CALL_TYPE_IPC.intelligenceList,
      CALL_TYPE_IPC.intelligenceSet,
      BRAIN_GOVERNANCE_IPC.status,
      BRAIN_GOVERNANCE_IPC.secondPassStatus,
      BRAIN_GOVERNANCE_IPC.secondPassStart,
      IPC.brainFieldDecision
    ]
  },
  {
    module: './confirm-window',
    channels: [
      CONNECTOR_CONFIRM_IPC.current,
      CONNECTOR_CONFIRM_IPC.decide,
      CONNECTOR_CONFIRM_IPC.cancel,
      CONNECTOR_CONFIRM_IPC.state,
      CONNECTOR_CONFIRM_IPC.state
    ]
  },
  {
    module: './permission-helper',
    channels: [
      PERMISSION_HELPER_IPC.getState,
      PERMISSION_HELPER_IPC.state,
      PERMISSION_HELPER_IPC.state,
      PERMISSION_HELPER_IPC.startDrag,
      PERMISSION_HELPER_IPC.reveal,
      PERMISSION_HELPER_IPC.cancel,
      PERMISSION_HELPER_IPC.relaunch
    ]
  }
]

/** Channels the main preload imports as values, so they are not sandboxed literals. */
const VALUE_IMPORTED: readonly string[] = [
  CALL_TYPE_IPC.list,
  CALL_TYPE_IPC.set,
  BRAIN_GOVERNANCE_IPC.forgetPerson,
  PERMISSION_HELPER_IPC.open
]

function sourceFile(source: string): ts.SourceFile {
  return ts.createSourceFile('module', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
}

function isSharedSpecifier(spec: string): boolean {
  return spec === '@shared' || spec.startsWith('@shared/') || /(?:^|\/)shared\//.test(spec)
}

function isIpcMethod(expr: ts.Expression): boolean {
  if (!ts.isPropertyAccessExpression(expr) || !ts.isIdentifier(expr.name)) return false
  if (!IPC_METHODS.has(expr.name.text)) return false
  return ts.isIdentifier(expr.expression) && expr.expression.text === 'ipcRenderer'
}

function literalText(node: ts.Node): string | null {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text
  return null
}

/** First argument of each ipcRenderer channel call. Null when that argument is not a string literal. */
function ipcChannelArguments(source: string): Array<string | null> {
  const out: Array<string | null> = []
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && isIpcMethod(node.expression) && node.arguments.length > 0) {
      out.push(literalText(node.arguments[0]))
    }
    ts.forEachChild(node, visit)
  }
  visit(sourceFile(source))
  return out
}

/** Every channel-shaped string literal, including one that is not passed to ipcRenderer. */
function channelShapedLiterals(source: string): string[] {
  const out: string[] = []
  const visit = (node: ts.Node): void => {
    const text = literalText(node)
    if (text !== null && CHANNEL.test(text)) out.push(text)
    ts.forEachChild(node, visit)
  }
  visit(sourceFile(source))
  return out
}

function isTypeOnlyImport(stmt: ts.ImportDeclaration): boolean {
  const clause = stmt.importClause
  if (!clause) return false
  if (clause.isTypeOnly) return true
  if (clause.name) return false
  const named = clause.namedBindings
  if (!named || !ts.isNamedImports(named)) return false
  return named.elements.length > 0 && named.elements.every((element) => element.isTypeOnly)
}

function valueImportSpecifiers(source: string): string[] {
  const out: string[] = []
  for (const stmt of sourceFile(source).statements) {
    if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier)) {
      if (!isTypeOnlyImport(stmt)) out.push(stmt.moduleSpecifier.text)
      continue
    }
    if (
      ts.isExportDeclaration(stmt) &&
      stmt.moduleSpecifier &&
      ts.isStringLiteral(stmt.moduleSpecifier) &&
      !stmt.isTypeOnly
    ) {
      out.push(stmt.moduleSpecifier.text)
      continue
    }
    if (ts.isImportEqualsDeclaration(stmt) && ts.isExternalModuleReference(stmt.moduleReference)) {
      const expr = stmt.moduleReference.expression
      if (ts.isStringLiteral(expr)) out.push(expr.text)
    }
  }
  return out
}

/** import() and require() calls. A comment that mentions require() does not count. */
function dynamicLoadCount(source: string): number {
  let count = 0
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const imported = node.expression.kind === ts.SyntaxKind.ImportKeyword
      const required = ts.isIdentifier(node.expression) && node.expression.text === 'require'
      if (imported || required) count += 1
    }
    ts.forEachChild(node, visit)
  }
  visit(sourceFile(source))
  return count
}

/** True when every shared import uses the `import type` form (inline `type` bindings do not qualify). */
function sharedImportsAreImportType(source: string): boolean {
  for (const stmt of sourceFile(source).statements) {
    if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) continue
    if (!isSharedSpecifier(stmt.moduleSpecifier.text)) continue
    if (stmt.importClause?.isTypeOnly !== true) return false
  }
  return true
}

function sortedUnique(values: readonly string[]): string[] {
  return [...new Set(values)].sort()
}

/** `Object.property` accesses. A comment or a string that spells the same text does not count. */
function memberAccessCount(source: string, objectName: string, propertyName: string): number {
  let count = 0
  const visit = (node: ts.Node): void => {
    if (
      ts.isPropertyAccessExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === objectName &&
      node.name.text === propertyName
    ) {
      count += 1
    }
    ts.forEachChild(node, visit)
  }
  visit(sourceFile(source))
  return count
}

describe('MF-52 sandboxed preload channel literals', () => {
  for (const { module, channels } of PRELOADS) {
    const expected = [...channels]

    it(`${module} channel literals equal the shared constants`, () => {
      const text = readModuleSource(__dirname, module).text
      expect(channelShapedLiterals(text), module).toEqual(expected)
    })

    it(`${module} passes those channels to ipcRenderer as string literals`, () => {
      const text = readModuleSource(__dirname, module).text
      expect(ipcChannelArguments(text), module).toEqual(expected)
    })

    it(`${module} value-imports only electron and keeps shared imports as import type`, () => {
      const text = readModuleSource(__dirname, module).text
      expect(valueImportSpecifiers(text), module).toEqual(['electron'])
      expect(sharedImportsAreImportType(text), module).toBe(true)
      expect(dynamicLoadCount(text), module).toBe(0)
    })
  }

  it('covers every channel in the four shared maps, as a literal or a main-preload value import', () => {
    const maps = [
      ...Object.values(CALL_TYPE_IPC),
      ...Object.values(BRAIN_GOVERNANCE_IPC),
      ...Object.values(CONNECTOR_CONFIRM_IPC),
      ...Object.values(PERMISSION_HELPER_IPC)
    ]
    const mapValues = new Set<string>(maps)
    const literals = PRELOADS.flatMap((row) => row.channels).filter((channel) => mapValues.has(channel))
    expect(sortedUnique([...literals, ...VALUE_IMPORTED])).toEqual(sortedUnique(maps))
  })

  it('keeps the remaining map channels on value imports in the main preload', () => {
    const bridges: ReadonlyArray<{
      module: string
      objectName: string
      propertyName: string
      channel: string
    }> = [
      { module: './call-type', objectName: 'CALL_TYPE_IPC', propertyName: 'list', channel: CALL_TYPE_IPC.list },
      { module: './call-type', objectName: 'CALL_TYPE_IPC', propertyName: 'set', channel: CALL_TYPE_IPC.set },
      {
        module: './brain-governance',
        objectName: 'BRAIN_GOVERNANCE_IPC',
        propertyName: 'forgetPerson',
        channel: BRAIN_GOVERNANCE_IPC.forgetPerson
      },
      {
        module: './index',
        objectName: 'PERMISSION_HELPER_IPC',
        propertyName: 'open',
        channel: PERMISSION_HELPER_IPC.open
      }
    ]
    for (const bridge of bridges) {
      const text = readModuleSource(__dirname, bridge.module).text
      const ident = `${bridge.objectName}.${bridge.propertyName}`
      expect(memberAccessCount(text, bridge.objectName, bridge.propertyName), ident).toBeGreaterThan(0)
      expect(channelShapedLiterals(text), ident).not.toContain(bridge.channel)
    }
  })
})

describe('preload channel literal reader', () => {
  it('reads call-site literals in order and skips comments and non-channels', () => {
    const source = [
      "import type { BrainRead } from '@shared/brain'",
      "// ipcRenderer.invoke('brain:commented')",
      "const kind: 'accept' | 'dismiss' = 'accept'",
      "ipcRenderer.invoke('brain:read')",
      'ipcRenderer.on("brain:status", handler)',
      "ipcRenderer.removeListener('brain:status', handler)",
      'ipcRenderer.invoke(`brain:backfill`)'
    ].join('\n')
    const expected = ['brain:read', 'brain:status', 'brain:status', 'brain:backfill']
    expect(channelShapedLiterals(source)).toEqual(expected)
    expect(ipcChannelArguments(source)).toEqual(expected)
  })

  it('records a non-literal channel argument as missing', () => {
    const source = "const channel = 'brain:read'\nipcRenderer.invoke(channel)\n"
    expect(channelShapedLiterals(source)).toEqual(['brain:read'])
    expect(ipcChannelArguments(source)).toEqual([null])
  })

  it('records a template channel as missing', () => {
    const source = 'ipcRenderer.invoke(`brain:${name}`)\n'
    expect(channelShapedLiterals(source)).toEqual([])
    expect(ipcChannelArguments(source)).toEqual([null])
  })

  it('does not throw on empty or broken source', () => {
    for (const source of ['', 'import {', 'ipcRenderer.invoke(', '/*']) {
      expect(() => ipcChannelArguments(source)).not.toThrow()
      expect(() => channelShapedLiterals(source)).not.toThrow()
      expect(() => valueImportSpecifiers(source)).not.toThrow()
      expect(() => sharedImportsAreImportType(source)).not.toThrow()
    }
    expect(ipcChannelArguments('')).toEqual([])
    expect(channelShapedLiterals('')).toEqual([])
    expect(valueImportSpecifiers('')).toEqual([])
    expect(sharedImportsAreImportType('')).toBe(true)
  })

  it('treats import type as safe and a value import from shared as a bundle split', () => {
    expect(valueImportSpecifiers("import type { A } from '@shared/call-type-ipc'\n")).toEqual([])
    expect(sharedImportsAreImportType("import type { A } from '@shared/call-type-ipc'\n")).toBe(true)
    expect(valueImportSpecifiers("import { CALL_TYPE_IPC } from '@shared/call-type-ipc'\n")).toEqual([
      '@shared/call-type-ipc'
    ])
    expect(sharedImportsAreImportType("import { CALL_TYPE_IPC } from '@shared/call-type-ipc'\n")).toBe(false)
    expect(valueImportSpecifiers("import { type A, CALL_TYPE_IPC } from '@shared/x'\n")).toEqual(['@shared/x'])
    expect(valueImportSpecifiers("import { type A, type B } from '@shared/x'\n")).toEqual([])
    expect(sharedImportsAreImportType("import { type A } from '@shared/x'\n")).toBe(false)
    expect(valueImportSpecifiers("import Foo from '@shared/x'\n")).toEqual(['@shared/x'])
    expect(valueImportSpecifiers("import * as Foo from '@shared/x'\n")).toEqual(['@shared/x'])
    expect(valueImportSpecifiers("import {\n  type A\n} from '@shared/x'\n")).toEqual([])
    expect(sharedImportsAreImportType("import {\n  type A\n} from '@shared/x'\n")).toBe(false)
    expect(valueImportSpecifiers("import type {\n  A\n} from '@shared/x'\n")).toEqual([])
    expect(sharedImportsAreImportType("import type {\n  A\n} from '@shared/x'\n")).toBe(true)
    expect(valueImportSpecifiers("import {\n  A\n} from '../shared/x'\n")).toEqual(['../shared/x'])
    expect(sharedImportsAreImportType("import {\n  A\n} from '../shared/x'\n")).toBe(false)
    const commented = [
      "import { contextBridge, ipcRenderer } from 'electron'",
      '/** a value import shared with the main preload would split a chunk */',
      "import type { HelperView } from '@shared/permission-helper'"
    ].join('\n')
    expect(valueImportSpecifiers(commented)).toEqual(['electron'])
    expect(sharedImportsAreImportType(commented)).toBe(true)
    expect(valueImportSpecifiers("export { CALL_TYPE_IPC } from '@shared/call-type-ipc'\n")).toEqual([
      '@shared/call-type-ipc'
    ])
    expect(valueImportSpecifiers("export type { A } from '@shared/call-type-ipc'\n")).toEqual([])
    expect(valueImportSpecifiers("import ipc = require('electron')\n")).toEqual(['electron'])
    expect(dynamicLoadCount("import('@shared/ipc')\nrequire('@shared/ipc')\n")).toBe(2)
    expect(dynamicLoadCount("// require('@shared/ipc')\n")).toBe(0)
  })

  it('counts a member access and ignores the same spelling in a comment or a string', () => {
    const source = [
      '// CALL_TYPE_IPC.list',
      'const label = "CALL_TYPE_IPC.list"',
      'ipc.invoke(CALL_TYPE_IPC.list)'
    ].join('\n')
    expect(memberAccessCount(source, 'CALL_TYPE_IPC', 'list')).toBe(1)
    expect(memberAccessCount(source, 'CALL_TYPE_IPC', 'set')).toBe(0)
  })
})
