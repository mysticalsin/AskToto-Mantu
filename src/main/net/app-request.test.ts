import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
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

/** Every place of the main process that uses `net.fetch` or `net.request` itself, as `file:line`. */
function directUses(): string[] {
  const root = join(__dirname, '..')
  const dot = (name: string): string => [name, 'ts'].join('.')
  const wrapper = join('net', dot('app-request'))
  const found: string[] = []
  for (const entry of readdirSync(root, { recursive: true, encoding: 'utf8' })) {
    if (!entry.endsWith(dot('')) || entry.endsWith(dot('.test')) || entry === wrapper) continue
    const text = readFileSync(join(root, entry), 'utf8')
    if (!/\bnet\s*\??\.\s*(fetch|request)\b/.test(text)) continue // only what may match is worth parsing
    const source = ts.createSourceFile(entry, text, ts.ScriptTarget.Latest, true)
    const visit = (node: ts.Node): void => {
      const direct =
        ts.isPropertyAccessExpression(node) &&
        ['fetch', 'request'].includes(node.name.text) &&
        /(^|\.)net$/.test(node.expression.getText(source)) &&
        // `typeof net.fetch` only asks whether it is there.
        !ts.isTypeOfExpression(node.parent) &&
        // The one reader of local files: it is given a file address only (see the model protocol).
        !(entry === dot('index') && readsLocalFiles(node, source))
      if (direct) {
        const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1
        found.push(`${relative(root, join(root, entry)).split(sep).join('/')}:${line}`)
      }
      ts.forEachChild(node, visit)
    }
    visit(source)
  }
  return found.sort()
}

function readsLocalFiles(node: ts.Node, source: ts.SourceFile): boolean {
  const reader = node.parent.parent?.parent
  return !!reader && ts.isPropertyAssignment(reader) && reader.name.getText(source) === 'readLocal'
}

describe('the main process asks Chromium only through this module', () => {
  it('no other file calls net.fetch or net.request', () => {
    expect(directUses()).toEqual([])
  })
})
