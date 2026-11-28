import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readModuleSource } from '../../../../test-helpers/module-source'
import { companyKnowledgeStatus } from './company-knowledge-copy'
import { CompanyKnowledgeRow } from './CompanyKnowledgeRow'

class MiniNode {
  nodeType = 1
  nodeName: string
  tagName: string
  childNodes: MiniNode[] = []
  parentNode: MiniNode | null = null
  ownerDocument: MiniDoc
  namespaceURI: string | null
  style: Record<string, string> = {}
  attributes = new Map<string, string>()
  className = ''
  classList = { length: 0, add: () => undefined, remove: () => undefined, contains: () => false }
  text = ''
  value = ''
  private listeners = new Map<string, Set<(event: MiniEvent) => void>>()

  constructor(doc: MiniDoc, name: string, namespace: string | null = null) {
    this.ownerDocument = doc
    this.nodeName = name.toUpperCase()
    this.tagName = this.nodeName
    this.namespaceURI = namespace
  }

  get textContent(): string {
    if (this.nodeType === 3) return this.text
    return this.childNodes.map((child) => child.textContent).join('')
  }

  set textContent(value: string) {
    this.childNodes = []
    if (value) {
      const text = this.ownerDocument.createTextNode(value)
      text.parentNode = this
      this.childNodes.push(text)
    }
  }

  appendChild<T extends MiniNode>(child: T): T {
    child.parentNode?.removeChild(child)
    child.parentNode = this
    this.childNodes.push(child)
    return child
  }

  insertBefore<T extends MiniNode>(child: T, before: MiniNode | null): T {
    child.parentNode?.removeChild(child)
    child.parentNode = this
    const at = before ? this.childNodes.indexOf(before) : -1
    if (at < 0) this.childNodes.push(child)
    else this.childNodes.splice(at, 0, child)
    return child
  }

  removeChild<T extends MiniNode>(child: T): T {
    const at = this.childNodes.indexOf(child)
    if (at >= 0) this.childNodes.splice(at, 1)
    child.parentNode = null
    return child
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, String(value))
    if (name === 'class') this.className = String(value)
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name)
    if (name === 'class') this.className = ''
  }

  hasAttribute(name: string): boolean {
    return this.attributes.has(name)
  }

  getAttributeNames(): string[] {
    return [...this.attributes.keys()]
  }

  addEventListener(type: string, fn: (event: MiniEvent) => void): void {
    const set = this.listeners.get(type) ?? new Set()
    set.add(fn)
    this.listeners.set(type, set)
  }

  removeEventListener(type: string, fn: (event: MiniEvent) => void): void {
    this.listeners.get(type)?.delete(fn)
  }

  focus(): void {
    this.ownerDocument.activeElement = this
  }

  click(): void {
    this.dispatch('click')
  }

  dispatch(type: string): void {
    const event = new MiniEvent(type, this)
    let node: MiniNode | null = this
    while (node) {
      event.currentTarget = node
      for (const fn of [...(node.listeners.get(type) ?? [])]) fn(event)
      if (event.stopped) break
      node = node.parentNode
    }
  }
}

class MiniEvent {
  type: string
  target: MiniNode
  currentTarget: MiniNode
  bubbles = true
  cancelable = true
  defaultPrevented = false
  stopped = false
  nativeEvent: MiniEvent

  constructor(type: string, target: MiniNode) {
    this.type = type
    this.target = target
    this.currentTarget = target
    this.nativeEvent = this
  }

  preventDefault(): void {
    this.defaultPrevented = true
  }

  stopPropagation(): void {
    this.stopped = true
  }
}

class MiniDoc extends MiniNode {
  nodeType = 9
  documentElement: MiniNode
  body: MiniNode
  activeElement: MiniNode | null = null

  constructor() {
    super(null as unknown as MiniDoc, '#document')
    this.ownerDocument = this
    this.documentElement = new MiniNode(this, 'html')
    this.body = new MiniNode(this, 'body')
    this.appendChild(this.documentElement)
    this.documentElement.appendChild(this.body)
  }

  createElement(name: string): MiniNode {
    return new MiniNode(this, name)
  }

  createElementNS(_namespace: string, name: string): MiniNode {
    return new MiniNode(this, name, _namespace)
  }

  createTextNode(text: string): MiniNode {
    const node = new MiniNode(this, '#text')
    node.nodeType = 3
    node.text = text
    return node
  }

  createComment(text: string): MiniNode {
    const node = new MiniNode(this, '#comment')
    node.nodeType = 8
    node.text = text
    return node
  }
}

const MINE = `cmcp-${'b'.repeat(24)}`
const CONNECTED = 'Connected. Company knowledge is read-only until you share a page.'
const QUERY_TOOL = {
  name: 'search',
  description: 'https://secret.example/tool',
  allowed: true,
  researchable: true
}

function tagged(host: MiniNode, name: string): MiniNode[] {
  const found: MiniNode[] = []
  const walk = (node: MiniNode): void => {
    if (node.tagName === name) found.push(node)
    for (const child of node.childNodes) walk(child)
  }
  walk(host)
  return found
}

async function typeInto(host: MiniNode, value: string): Promise<void> {
  const input = tagged(host, 'INPUT')[0]
  expect(input).toBeTruthy()
  if (!input) return
  input.value = value
  await act(async () => {
    input.dispatch('input')
  })
}

function buttons(host: MiniNode): MiniNode[] {
  const found: MiniNode[] = []
  const walk = (node: MiniNode): void => {
    if (node.tagName === 'BUTTON') found.push(node)
    for (const child of node.childNodes) walk(child)
  }
  walk(host)
  return found
}

function buttonText(host: MiniNode, text: string): MiniNode | undefined {
  return buttons(host).find((node) => node.textContent.includes(text))
}

describe('company knowledge controls', () => {
  let root: Root | null = null
  const ticks: Array<() => void> = []

  afterEach(() => {
    act(() => root?.unmount())
    root = null
    ticks.splice(0)
    vi.unstubAllGlobals()
  })

  function install(toto: unknown): MiniDoc {
    const doc = new MiniDoc()
    const windowLike = {
      document: doc,
      HTMLElement: MiniNode,
      HTMLIFrameElement: class HTMLIFrameElement {},
      Element: MiniNode,
      Node: MiniNode,
      SVGElement: MiniNode,
      navigator: { platform: 'MacIntel', userAgent: 'test' },
      getComputedStyle: () => ({ getPropertyValue: () => '' }),
      requestAnimationFrame: (fn: () => void) => setTimeout(fn, 0),
      cancelAnimationFrame: (id: number) => clearTimeout(id),
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      setTimeout,
      clearTimeout,
      setInterval: (fn: () => void) => {
        ticks.push(fn)
        return ticks.length
      },
      clearInterval: () => undefined,
      toto
    }
    Object.assign(doc, { defaultView: windowLike })
    vi.stubGlobal('document', doc)
    vi.stubGlobal('window', windowLike)
    vi.stubGlobal('HTMLElement', MiniNode)
    vi.stubGlobal('Element', MiniNode)
    vi.stubGlobal('Node', MiniNode)
    vi.stubGlobal('SVGElement', MiniNode)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    return doc
  }

  async function mount(node: JSX.Element, toto: unknown): Promise<MiniNode> {
    act(() => root?.unmount())
    const doc = install(toto)
    const host = doc.createElement('div')
    doc.body.appendChild(host)
    root = createRoot(host as unknown as Element)
    await act(async () => {
      root?.render(node)
    })
    return host
  }

  it('binds only an enabled server that has no catalog id, and the poll does not bind', async () => {
    const calls: Array<{ op: string; id?: string }> = []
    const brainStructure = vi.fn(async (req: { op: string; id?: string }) => {
      calls.push(req)
      if (req.op === 'bind-server') return { ok: true, line: CONNECTED, items: [], progress: '' }
      return { ok: true, line: 'Off', items: [], progress: '' }
    })
    const list = vi.fn(async () => ({
      ok: true,
      servers: [
        { id: MINE, label: 'Mine', state: 'enabled', target: 'https://secret.example', tools: [QUERY_TOOL] },
        {
          id: `cmcp-${'c'.repeat(24)}`,
          label: 'Catalog',
          state: 'enabled',
          catalogId: 'company-brain',
          target: 'https://secret.example/catalog'
        },
        { id: `cmcp-${'d'.repeat(24)}`, label: 'Paused', state: 'review', target: 'https://secret.example/paused' }
      ]
    }))
    const host = await mount(<CompanyKnowledgeRow />, { brainStructure, customMcp: { list } })
    const bind = buttonText(host, 'Use Mine as company knowledge')
    expect(bind).toBeTruthy()
    expect(buttons(host)).toHaveLength(1)
    expect(host.textContent).not.toContain('secret.example')
    expect(calls.filter((call) => call.op === 'bind-server')).toEqual([])
    expect(calls.some((call) => call.op === 'share' || call.op === 'share-preview')).toBe(false)
    await act(async () => {
      bind?.click()
    })
    expect(calls.filter((call) => call.op === 'bind-server')).toEqual([{ op: 'bind-server', id: MINE }])
    expect(host.textContent).toContain(companyKnowledgeStatus(CONNECTED))
    const bound = calls.filter((call) => call.op === 'bind-server').length
    await act(async () => {
      ticks[0]?.()
      await Promise.resolve()
    })
    expect(calls.filter((call) => call.op === 'bind-server')).toHaveLength(bound)
    expect(calls.filter((call) => call.op === 'company-status').length).toBeGreaterThan(1)
  })

  it('keeps the bind result when an older status arrives later', async () => {
    let releaseStatus: (view: { ok: boolean; line: string; items: []; progress: string }) => void = () => undefined
    let hangNext = false
    const brainStructure = vi.fn((req: { op: string }) => {
      if (req.op === 'company-status' && hangNext) {
        hangNext = false
        return new Promise((resolve) => {
          releaseStatus = resolve
        })
      }
      if (req.op === 'bind-server') return Promise.resolve({ ok: true, line: CONNECTED, items: [], progress: '' })
      return Promise.resolve({ ok: true, line: 'Off', items: [], progress: '' })
    })
    const list = vi.fn(async () => ({
      ok: true,
      servers: [{ id: MINE, label: 'Mine', state: 'enabled', target: 'https://secret.example', tools: [QUERY_TOOL] }]
    }))
    const host = await mount(<CompanyKnowledgeRow />, { brainStructure, customMcp: { list } })
    hangNext = true
    await act(async () => {
      ticks[0]?.()
      await Promise.resolve()
    })
    await act(async () => {
      buttonText(host, 'Use Mine as company knowledge')?.click()
    })
    expect(host.textContent).toContain(companyKnowledgeStatus(CONNECTED))
    await act(async () => {
      releaseStatus({ ok: true, line: 'Off', items: [], progress: '' })
    })
    expect(host.textContent).toContain(companyKnowledgeStatus(CONNECTED))
    expect(host.textContent).not.toContain('https://secret.example')
  })

  it('puts the share control on the Brain section', () => {
    const tab = readModuleSource(__dirname, './IntelligenceTab').text
    const brain = tab.slice(tab.indexOf('title="Brain"'), tab.indexOf('title="Mantu Intelligence"'))
    expect(brain).toContain('<CompanyPageShares')
  })

  it('shares a page only after the preview, and a refused preview never sends', async () => {
    const { CompanyPageShare } = await import('./CompanyPageShare')
    const ops: Array<{ op: string; path?: string }> = []
    const brainStructure = async (req: { op: string; path?: string }) => {
      ops.push(req)
      if (req.op === 'share-preview') return { ok: true, line: 'North pier', items: [], progress: '' }
      if (req.op === 'share') return { ok: true, line: 'Shared.', items: [], progress: '' }
      return { ok: false, line: 'Company knowledge is unavailable.', items: [], progress: '' }
    }
    const host = await mount(<CompanyPageShare path="people/ada.md" />, { brainStructure })
    expect(buttonText(host, 'Share this page')).toBeTruthy()
    await act(async () => {
      buttonText(host, 'Share this page')?.click()
    })
    expect(ops).toEqual([{ op: 'share-preview', path: 'people/ada.md' }])
    expect(host.textContent).toContain('North pier')
    expect(host.textContent).not.toContain('Shared.')
    await act(async () => {
      buttonText(host, 'Send this page')?.click()
    })
    expect(ops.map((call) => call.op)).toEqual(['share-preview', 'share'])
    expect(host.textContent).toContain('Shared.')

    for (const path of ['meetings/2026-04-02-cedar/transcript.md', 'people/secret.md']) {
      const refused: string[] = []
      const refuse = async (req: { op: string }) => {
        refused.push(req.op)
        return { ok: false, error: 'refused', line: '', items: [], progress: '' }
      }
      const blocked = await mount(<CompanyPageShare path={path} />, { brainStructure: refuse })
      await act(async () => {
        buttonText(blocked, 'Share this page')?.click()
      })
      await act(async () => {
        buttonText(blocked, 'Share this page')?.click()
      })
      expect(refused).toEqual(['share-preview', 'share-preview'])
      expect(blocked.textContent).not.toContain('Shared.')
    }
  })

  it('shows the failure line the share call returns', async () => {
    const { CompanyPageShare } = await import('./CompanyPageShare')
    const brainStructure = async (req: { op: string }) => {
      if (req.op === 'share-preview') return { ok: true, line: 'North pier', items: [], progress: '' }
      return { ok: false, line: 'Could not share.', items: [], progress: '' }
    }
    const host = await mount(<CompanyPageShare path="people/ada.md" />, { brainStructure })
    await act(async () => {
      buttonText(host, 'Share this page')?.click()
    })
    await act(async () => {
      buttonText(host, 'Send this page')?.click()
    })
    expect(host.textContent).toContain('Could not share.')
  })

  it('keeps only a foundation-relative page path', async () => {
    const { foundationSharePaths } = await import('./CompanyPageShare')
    expect(foundationSharePaths(['people/ada.md: orphan', 'index.md: index'])).toEqual(['people/ada.md'])
    expect(foundationSharePaths(['../people/ada.md: outside', 'people\\ada.md: folder'])).toEqual([])
    expect(foundationSharePaths(['C:/people/ada.md: folder'])).toEqual([])
  })

  it('shows the bind button after a server is enabled while the tab stays open', async () => {
    const calls: Array<{ op: string; id?: string }> = []
    const brainStructure = vi.fn(async (req: { op: string; id?: string }) => {
      calls.push(req)
      if (req.op === 'bind-server') return { ok: true, line: CONNECTED, items: [], progress: '' }
      return { ok: true, line: 'Off', items: [], progress: '' }
    })
    let listed = false
    const list = vi.fn(async () => {
      if (!listed) return { ok: true, servers: [] }
      return {
        ok: true,
        servers: [
          {
            id: MINE,
            label: 'Mine',
            state: 'enabled',
            target: 'https://secret.example',
            tools: [QUERY_TOOL]
          }
        ]
      }
    })
    const host = await mount(<CompanyKnowledgeRow />, { brainStructure, customMcp: { list } })
    expect(buttonText(host, 'Use Mine as company knowledge')).toBeUndefined()
    expect(calls.filter((call) => call.op === 'bind-server')).toEqual([])
    listed = true
    await act(async () => {
      ticks[0]?.()
      await Promise.resolve()
    })
    expect(buttonText(host, 'Use Mine as company knowledge')).toBeTruthy()
    expect(host.textContent).not.toContain('secret.example')
    expect(host.textContent).not.toContain('search')
    expect(calls.filter((call) => call.op === 'bind-server')).toEqual([])
    await act(async () => {
      buttonText(host, 'Use Mine as company knowledge')?.click()
    })
    expect(calls.filter((call) => call.op === 'bind-server')).toEqual([{ op: 'bind-server', id: MINE }])
  })

  it('keeps a newer server list when an older one arrives later', async () => {
    let releaseFirst: (value: unknown) => void = () => undefined
    let n = 0
    const list = vi.fn(() => {
      n += 1
      if (n === 1) {
        return new Promise((resolve) => {
          releaseFirst = resolve
        })
      }
      return Promise.resolve({
        ok: true,
        servers: [{ id: MINE, label: 'Mine', state: 'enabled', tools: [QUERY_TOOL] }]
      })
    })
    const host = await mount(<CompanyKnowledgeRow />, {
      brainStructure: async () => ({ ok: true, line: 'Off', items: [], progress: '' }),
      customMcp: { list }
    })
    await act(async () => {
      ticks[0]?.()
      await Promise.resolve()
    })
    expect(buttonText(host, 'Use Mine as company knowledge')).toBeTruthy()
    await act(async () => {
      releaseFirst({ ok: true, servers: [] })
    })
    expect(buttonText(host, 'Use Mine as company knowledge')).toBeTruthy()
  })

  it('hides the bind button unless a tool is an allowed researchable read', async () => {
    const hidden = [
      [{ name: 'share_page', description: 'https://secret.example/write', allowed: true, researchable: false }],
      [{ name: 'search', description: 'https://secret.example/tool', allowed: false, researchable: true }]
    ]
    for (const tools of hidden) {
      const list = vi.fn(async () => ({
        ok: true,
        servers: [{ id: MINE, label: 'Mine', state: 'enabled', target: 'https://secret.example', tools }]
      }))
      const host = await mount(<CompanyKnowledgeRow />, {
        brainStructure: async () => ({ ok: true, line: 'Off', items: [], progress: '' }),
        customMcp: { list }
      })
      expect(buttons(host)).toHaveLength(0)
      expect(host.textContent).not.toContain('secret.example')
      expect(host.textContent).not.toContain('share_page')
    }
  })

  it('shares a typed page from an organized brain, and a path change previews again', async () => {
    const { CompanyPageShares } = await import('./CompanyPageShare')
    const ops: Array<{ op: string; path?: string }> = []
    const brainStructure = async (req: { op: string; path?: string }) => {
      ops.push(req)
      if (req.op === 'share-preview') return { ok: true, line: 'North pier', items: [], progress: '' }
      if (req.op === 'share') return { ok: true, line: 'Shared.', items: [], progress: '' }
      return { ok: false, line: 'Company knowledge is unavailable.', items: [], progress: '' }
    }
    const host = await mount(<CompanyPageShares items={[]} />, { brainStructure })
    await typeInto(host, 'people/ada.md')
    expect(buttonText(host, 'Share this page')).toBeTruthy()
    await act(async () => {
      buttonText(host, 'Share this page')?.click()
    })
    expect(ops).toEqual([{ op: 'share-preview', path: 'people/ada.md' }])
    expect(host.textContent).toContain('North pier')
    expect(host.textContent).not.toContain('Shared.')
    await act(async () => {
      buttonText(host, 'Send this page')?.click()
    })
    expect(ops.map((call) => call.op)).toEqual(['share-preview', 'share'])
    expect(host.textContent).toContain('Shared.')
    await typeInto(host, 'people/bea.md')
    expect(host.textContent).not.toContain('North pier')
    expect(host.textContent).not.toContain('Shared.')
    expect(buttonText(host, 'Send this page')).toBeUndefined()
    await act(async () => {
      buttonText(host, 'Share this page')?.click()
    })
    expect(ops.at(-1)).toEqual({ op: 'share-preview', path: 'people/bea.md' })
  })

  it('stays on preview when a transcript path is refused, and shows Refused', async () => {
    const { CompanyPageShares } = await import('./CompanyPageShare')
    const ops: string[] = []
    const brainStructure = async (req: { op: string }) => {
      ops.push(req.op)
      return { ok: false, error: 'refused', line: 'Refused.', items: [], progress: '' }
    }
    const host = await mount(<CompanyPageShares items={[]} />, { brainStructure })
    await typeInto(host, 'meetings/2026-04-02-cedar/transcript.md')
    await act(async () => {
      buttonText(host, 'Share this page')?.click()
    })
    expect(host.textContent).toContain('Refused.')
    expect(buttonText(host, 'Send this page')).toBeUndefined()
    await act(async () => {
      buttonText(host, 'Share this page')?.click()
    })
    expect(ops).toEqual(['share-preview', 'share-preview'])
    expect(host.textContent).not.toContain('Shared.')
  })

  it('does not offer share for a path that leaves the foundation', async () => {
    const { CompanyPageShares } = await import('./CompanyPageShare')
    const host = await mount(<CompanyPageShares items={[]} />, {
      brainStructure: async () => ({ ok: false, line: '', items: [], progress: '' })
    })
    for (const path of [
      '../people/ada.md',
      'people/../ada.md',
      'people\\ada.md',
      'C:/people/ada.md',
      'index.md',
      'people/ada.md: extra'
    ]) {
      await typeInto(host, path)
      expect(buttonText(host, 'Share this page')).toBeUndefined()
    }
  })

  it('ignores a preview that returns after the path has changed', async () => {
    const { CompanyPageShares } = await import('./CompanyPageShare')
    let release: (view: { ok: boolean; line: string; items: []; progress: string }) => void = () => undefined
    const ops: Array<{ op: string; path?: string }> = []
    const brainStructure = (req: { op: string; path?: string }) => {
      ops.push(req)
      if (req.path === 'people/ada.md') {
        return new Promise((resolve) => {
          release = resolve
        })
      }
      return Promise.resolve({ ok: true, line: 'Bea note', items: [], progress: '' })
    }
    const host = await mount(<CompanyPageShares items={[]} />, { brainStructure })
    await typeInto(host, 'people/ada.md')
    await act(async () => {
      buttonText(host, 'Share this page')?.click()
    })
    await typeInto(host, 'people/bea.md')
    await act(async () => {
      release({ ok: true, line: 'North pier', items: [], progress: '' })
    })
    expect(host.textContent).not.toContain('North pier')
    expect(buttonText(host, 'Send this page')).toBeUndefined()
    await act(async () => {
      buttonText(host, 'Share this page')?.click()
    })
    expect(ops.map((call) => call.op)).toEqual(['share-preview', 'share-preview'])
    expect(ops.at(-1)).toEqual({ op: 'share-preview', path: 'people/bea.md' })
    expect(host.textContent).toContain('Bea note')
  })
})
