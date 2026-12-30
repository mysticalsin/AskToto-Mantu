import { readdirSync, readFileSync } from 'node:fs'
import { join, sep } from 'node:path'
import ts from 'typescript'
import { net } from 'electron'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { appFetch, appRequest } from './app-request'

vi.mock('electron', () => ({ net: { fetch: vi.fn(), request: vi.fn() } }))

beforeEach(() => {
  vi.mocked(net.fetch).mockReset()
  vi.mocked(net.request).mockReset()
})

describe('requests of the app carry no cookies', () => {
  it('appFetch passes the address, the redirect option and the signal through, without credentials', async () => {
    const answer = new Response('ok')
    vi.mocked(net.fetch).mockResolvedValue(answer)
    const signal = new AbortController().signal

    await expect(appFetch('https://example.test/a', { redirect: 'error', signal })).resolves.toBe(answer)
    await appFetch('https://example.test/b')

    expect(vi.mocked(net.fetch).mock.calls).toEqual([
      ['https://example.test/a', { redirect: 'error', signal, credentials: 'omit' }],
      ['https://example.test/b', { credentials: 'omit' }]
    ])
  })

  it('appFetch does not let a caller switch credentials back on', async () => {
    await appFetch('https://example.test/a', { credentials: 'include' })

    expect(net.fetch).toHaveBeenCalledWith('https://example.test/a', { credentials: 'omit' })
  })

  it('appRequest takes a string or an options object, and always omits credentials', () => {
    appRequest('https://example.test/a')
    appRequest({ url: 'https://example.test/b', method: 'GET', redirect: 'manual', credentials: 'include' })

    expect(vi.mocked(net.request).mock.calls).toEqual([
      [{ url: 'https://example.test/a', credentials: 'omit' }],
      [{ url: 'https://example.test/b', method: 'GET', redirect: 'manual', credentials: 'omit' }]
    ])
  })
})

/** What `net` may be used for elsewhere: to ask whether there is a connection, as a type, and to ask whether it is there. */
function isAllowed(use: ts.Node, source: ts.SourceFile): boolean {
  const owner = use.parent
  if (ts.isQualifiedName(owner) || ts.isTypeQueryNode(owner)) return true
  if (ts.isBinaryExpression(owner)) {
    return owner.left === use && owner.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken
  }
  if (!ts.isPropertyAccessExpression(owner) || owner.expression !== use) return false
  // The one reader of local files is given a file address only (see the model protocol).
  const reader = owner.parent.parent?.parent
  const readsLocalFiles = !!reader && ts.isPropertyAssignment(reader) && reader.name.getText(source) === 'readLocal'
  return owner.name.text === 'isOnline' || ts.isTypeOfExpression(owner.parent) || readsLocalFiles
}

/** The lines of a file that reach Chromium's network themselves: through `net`, whatever it is called there, or a session. */
function directUses(text: string): number[] {
  // Only what may match is worth parsing.
  if (
    !(/\bnet\b/.test(text) && text.includes('electron')) &&
    !/(session|partition\([^)]*\)|\bses)\s*\??\.\s*fetch\b/i.test(text)
  ) {
    return []
  }
  const source = ts.createSourceFile('main', text, ts.ScriptTarget.Latest, true)
  const names = new Set<string>()
  const uses: ts.Node[] = []
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node)) {
      const bindings = node.importClause?.namedBindings
      if (node.moduleSpecifier.getText(source) === "'electron'" && bindings && ts.isNamedImports(bindings)) {
        for (const item of bindings.elements)
          if ((item.propertyName ?? item.name).text === 'net') names.add(item.name.text)
      }
      return
    }
    if (ts.isIdentifier(node)) {
      const member = ts.isPropertyAccessExpression(node.parent) && node.parent.name === node
      if (member ? node.text === 'net' : names.has(node.text) && !ts.isPropertyAssignment(node.parent)) {
        uses.push(member ? node.parent : node)
      }
    }
    // `{ transport: net }`, `{ net }` and `const { net } = require('electron')` hand it on.
    if (ts.isPropertyAssignment(node) && ts.isIdentifier(node.initializer) && names.has(node.initializer.text)) {
      uses.push(node.initializer)
    }
    if (ts.isBindingElement(node) && (node.propertyName ?? node.name).getText(source) === 'net') uses.push(node)
    if (
      ts.isPropertyAccessExpression(node) &&
      node.name.text === 'fetch' &&
      /(session|partition\([^)]*\)|\bses)$/i.test(node.expression.getText(source))
    ) {
      uses.push(node.name)
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  const lines = uses.filter((use) => !isAllowed(use, source)).map((use) => use.getStart(source))
  return [...new Set(lines.map((at) => source.getLineAndCharacterOfPosition(at).line + 1))].sort((a, b) => a - b)
}

describe('the main process asks Chromium only through this module', () => {
  it.each([
    ["import { net } from 'electron'\nnet.fetch(url)", [2]],
    ["import { net } from 'electron'\nnet['fetch'](url)", [2]],
    ["import { net as chromium } from 'electron'\nchromium.request(url)", [2]],
    ["import { app, net } from 'electron'\nconst { fetch } = net", [2]],
    ["import { net } from 'electron'\nstart({ transport: net })", [2]],
    ["import { net } from 'electron'\nstart({ net })", [2]],
    ["import * as electron from 'electron'\nelectron.net.fetch(url)", [2]],
    ["const { net } = require('electron')\nnet.fetch(url)", [1]],
    [
      "import { session } from 'electron'\nsession.defaultSession.fetch(url)\nsession.fromPartition('a').fetch(url)",
      [2, 3]
    ],
    ["import { net } from 'electron'\nconst online = net.isOnline()", []],
    [
      "import { net } from 'electron'\ntype Fetch = typeof net.fetch\nconst ask = net && typeof net.fetch === 'function'",
      []
    ],
    ["import { net } from 'electron'\nprotocol({ readLocal: (url) => net.fetch(url) })", []],
    ["import { app } from 'electron'\naudit('net.proxy')\ndeps.fetch(url)", []]
  ])('%s', (text, lines) => {
    expect(directUses(text)).toEqual(lines)
  })

  it('no other file reaches Chromium itself', () => {
    const root = join(__dirname, '..')
    const found: string[] = []
    for (const entry of readdirSync(root, { recursive: true, encoding: 'utf8' })) {
      if (!/\.ts$/.test(entry) || /\.test\.ts$/.test(entry)) continue
      const text = readFileSync(join(root, entry), 'utf8')
      if (text.includes('export function appFetch(')) continue // the module itself
      for (const line of directUses(text)) found.push(`${entry.split(sep).join('/')}:${line}`)
    }
    expect(found).toEqual([])
  })
})
