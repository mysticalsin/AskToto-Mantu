import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AiCliFound } from '@shared/ai-clis'
import { AiConnectCard, rowsToShow } from './AiConnectCard'

const f = (key: AiCliFound['key'], over: Partial<AiCliFound> = {}): AiCliFound => ({
  key,
  label: key,
  installed: true,
  signedIn: true,
  askProvider: key === 'grok-cli' || key === 'dust-cli' ? null : (key as AiCliFound['askProvider']),
  installHow: 'x',
  ...over
})
const settings = { lastClickedCli: null, cliConnected: {}, allowedProviders: null, managedKeys: [] }

describe('AiConnectCard', () => {
  it('is ONE "Connect CLI" button, and never separate Claude Code or Codex connect buttons', () => {
    for (const variant of ['settings', 'onboarding'] as const) {
      const html = renderToStaticMarkup(
        createElement(AiConnectCard, { settings, patch: async () => ({}) as never, variant })
      )
      expect([...html.matchAll(/<button/g)]).toHaveLength(1)
      expect(html).toContain('Connect CLI')
      expect(html).not.toMatch(/Connect (Claude Code|Codex)/)
    }
  })

  it('uses the Dust connect button on both steps, with an accent selected state', () => {
    const dust =
      'no-drag cl-focus rounded-[8px] bg-[var(--cl-primary)] px-3 py-1.5 text-[12px] font-medium text-white'
    const buttonClass = (html: string): string => html.match(/<button[^>]*class="([^"]*)"/)?.[1] ?? ''
    for (const variant of ['settings', 'onboarding'] as const) {
      const html = renderToStaticMarkup(
        createElement(AiConnectCard, { settings, patch: async () => ({}) as never, variant })
      )
      const klass = buttonClass(html)
      expect(klass, variant).toContain(dust)
      expect(klass, variant).not.toContain('rounded-full')
      expect(klass, variant).not.toContain('bg-[var(--color-accent)]')
      expect(html).not.toMatch(/#[0-9a-fA-F]{3,6}|rgb\(|bg-(blue|green|red|orange|emerald|sky)-/)
    }
    const selected = renderToStaticMarkup(
      createElement(AiConnectCard, {
        settings,
        patch: async () => ({}) as never,
        variant: 'onboarding',
        initialFound: [f('claude-cli', { label: 'Claude Code' })]
      })
    )
    expect(selected).toContain('var(--color-accent)')
    expect(buttonClass(selected)).toContain(dust)
    expect(selected).not.toContain('rounded-full bg-[var(--color-accent)]')
  })

  it('onboarding and Settings list every tool in the sweep, including one that is not installed', () => {
    const all = [
      f('claude-cli'),
      f('codex-cli', { installed: false, signedIn: false }),
      f('grok-cli'),
      f('dust-cli', { installed: false })
    ]
    const keys = ['claude-cli', 'codex-cli', 'grok-cli', 'dust-cli']
    expect(rowsToShow(all, 'onboarding').map((x) => x.key)).toEqual(keys)
    expect(rowsToShow(all, 'settings').map((x) => x.key)).toEqual(keys)
  })
})

const AI_DETECT_TIMEOUT_COPY = 'Could not check local AI tools. Press Connect CLI to try again.'

class MiniEvent {
  type: string
  target: MiniNode
  currentTarget: MiniNode
  bubbles = true
  cancelable = true
  defaultPrevented = false
  stopped = false
  key = ''
  nativeEvent: MiniEvent
  timeStamp = 0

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

class MiniNode {
  nodeType = 1
  nodeName: string
  tagName: string
  childNodes: MiniNode[] = []
  parentNode: MiniNode | null = null
  ownerDocument: MiniDoc
  namespaceURI: string | null
  style: { setProperty: (name: string, value: string) => void; getPropertyValue: (name: string) => string } &
    Record<string, string>
  attributes = new Map<string, string>()
  className = ''
  classList: {
    add: (...tokens: string[]) => void
    remove: (...tokens: string[]) => void
    contains: (token: string) => boolean
  }
  text = ''
  value = ''
  checked = false
  disabled = false
  scrollTop = 0
  private listeners = new Map<string, Set<(event: MiniEvent) => void>>()

  constructor(doc: MiniDoc, name: string, namespace: string | null = null) {
    this.ownerDocument = doc
    this.nodeName = name.toUpperCase()
    this.tagName = this.nodeName
    this.namespaceURI = namespace
    const style: Record<string, string> = {}
    this.style = Object.assign(style, {
      setProperty: (prop: string, val: string) => {
        style[prop] = val
      },
      getPropertyValue: (prop: string) => style[prop] ?? ''
    })
    this.classList = {
      add: (...tokens: string[]) => {
        const have = new Set(this.className.split(/\s+/).filter(Boolean))
        for (const token of tokens) have.add(token)
        this.className = [...have].join(' ')
      },
      remove: (...tokens: string[]) => {
        const drop = new Set(tokens)
        this.className = this.className.split(/\s+/).filter((token) => token && !drop.has(token)).join(' ')
      },
      contains: (token: string) => this.className.split(/\s+/).includes(token)
    }
  }

  get textContent(): string {
    if (this.nodeType === 3 || this.nodeType === 8) return this.text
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

  remove(): void {
    this.parentNode?.removeChild(this)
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
  }

  hasAttribute(name: string): boolean {
    return this.attributes.has(name)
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

  getContext(): null {
    return null
  }

  querySelector(selector: string): MiniNode | null {
    return this.querySelectorAll(selector)[0] ?? null
  }

  querySelectorAll(selector: string): MiniNode[] {
    const parts = selector.split(',').map((part) => part.trim()).filter(Boolean)
    const found: MiniNode[] = []
    const visit = (node: MiniNode): void => {
      if (parts.some((part) => matches(node, part))) found.push(node)
      for (const child of node.childNodes) visit(child)
    }
    for (const child of this.childNodes) visit(child)
    return found
  }

  click(): void {
    if (this.disabled) return
    if (this.tagName === 'INPUT' && this.getAttribute('type') === 'checkbox') this.checked = !this.checked
    this.dispatch('click')
    if (this.tagName === 'INPUT') this.dispatch('input')
    if (this.tagName === 'INPUT' || this.tagName === 'BUTTON') this.dispatch('change')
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

class MiniDoc extends MiniNode {
  nodeType = 9
  nodeName = '#document'
  documentElement: MiniNode
  body: MiniNode
  activeElement: MiniNode | null = null
  visibilityState: DocumentVisibilityState = 'hidden'
  hidden = true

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

  createElementNS(namespace: string, name: string): MiniNode {
    return new MiniNode(this, name, namespace)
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

  getElementById(id: string): MiniNode | null {
    return this.querySelector(`#${id}`)
  }

  hasFocus(): boolean {
    return false
  }

  querySelector(selector: string): MiniNode | null {
    return this.querySelectorAll(selector)[0] ?? null
  }

  querySelectorAll(selector: string): MiniNode[] {
    const parts = selector.split(',').map((part) => part.trim()).filter(Boolean)
    const found: MiniNode[] = []
    const visit = (node: MiniNode): void => {
      if (parts.some((part) => matches(node, part))) found.push(node)
      for (const child of node.childNodes) visit(child)
    }
    visit(this)
    return found
  }
}

function matches(node: MiniNode, selector: string): boolean {
  if (node.nodeType !== 1) return false
  if (selector.startsWith('#')) return node.getAttribute('id') === selector.slice(1)
  if (selector.startsWith('.')) return node.classList.contains(selector.slice(1))
  if (selector.startsWith('[') && selector.endsWith(']')) {
    const body = selector.slice(1, -1)
    const [name, raw] = body.split('=')
    if (!raw) return node.hasAttribute(name)
    return node.getAttribute(name) === raw.replace(/^["']|["']$/g, '')
  }
  return node.tagName === selector.toUpperCase()
}

function installRendererDom(): MiniDoc {
  const doc = new MiniDoc()
  const windowLike = {
    document: doc,
    HTMLElement: MiniNode,
    HTMLIFrameElement: class HTMLIFrameElement {},
    Element: MiniNode,
    Node: MiniNode,
    SVGElement: MiniNode,
    localStorage: memoryStorage(),
    location: { href: 'http://127.0.0.1/', search: '' },
    navigator: { platform: 'MacIntel', userAgent: 'test' },
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    requestAnimationFrame: (fn: () => void) => setTimeout(fn, 0),
    cancelAnimationFrame: (id: number) => clearTimeout(id),
    matchMedia: () => ({
      matches: true,
      media: '',
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      addListener: () => undefined,
      removeListener: () => undefined,
      dispatchEvent: () => false
    }),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval
  }
  Object.assign(doc, { defaultView: windowLike })
  vi.stubGlobal('document', doc)
  vi.stubGlobal('window', windowLike)
  vi.stubGlobal('HTMLElement', MiniNode)
  vi.stubGlobal('Element', MiniNode)
  vi.stubGlobal('Node', MiniNode)
  vi.stubGlobal('SVGElement', MiniNode)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('localStorage', windowLike.localStorage)
  return doc
}

function memoryStorage(): Storage {
  const map = new Map<string, string>()
  return {
    get length() {
      return map.size
    },
    clear: () => map.clear(),
    getItem: (key: string) => map.get(key) ?? null,
    key: (index: number) => [...map.keys()][index] ?? null,
    removeItem: (key: string) => void map.delete(key),
    setItem: (key: string, value: string) => void map.set(key, String(value))
  }
}

describe('AiConnectCard detect timeout', () => {
  let root: Root | null = null

  afterEach(() => {
    act(() => root?.unmount())
    root = null
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('a hung aiClisDetect leaves loading for an inline retry status within 8s', async () => {
    vi.useFakeTimers()
    const doc = installRendererDom()
    const detect = vi.fn(() => new Promise<AiCliFound[]>(() => undefined))
    vi.stubGlobal('window', {
      ...(window as unknown as Record<string, unknown>),
      toto: { aiClisDetect: detect, aiClisConnect: vi.fn() }
    })
    const host = doc.createElement('div')
    doc.body.appendChild(host)
    root = createRoot(host as unknown as Element)
    await act(async () => {
      root?.render(createElement(AiConnectCard, { settings, patch: async () => ({}) as never, variant: 'onboarding' }))
    })
    expect(host.textContent).not.toContain(AI_DETECT_TIMEOUT_COPY)
    expect(host.textContent).toContain('Connect CLI')
    expect(vi.getTimerCount()).toBeGreaterThan(0)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(7_999)
    })
    expect(host.textContent).not.toContain(AI_DETECT_TIMEOUT_COPY)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1)
    })
    expect(host.textContent).toContain(AI_DETECT_TIMEOUT_COPY)
    expect(host.querySelector('[role="status"]')?.textContent).toContain(AI_DETECT_TIMEOUT_COPY)
    expect(host.textContent).toContain('Connect CLI')
  })

  it('unmounting clears the detect timer before it can settle', async () => {
    vi.useFakeTimers()
    const doc = installRendererDom()
    vi.stubGlobal('window', {
      ...(window as unknown as Record<string, unknown>),
      toto: { aiClisDetect: () => new Promise<AiCliFound[]>(() => undefined), aiClisConnect: vi.fn() }
    })
    const host = doc.createElement('div')
    doc.body.appendChild(host)
    root = createRoot(host as unknown as Element)
    await act(async () => {
      root?.render(createElement(AiConnectCard, { settings, patch: async () => ({}) as never, variant: 'settings' }))
    })
    const armed = vi.getTimerCount()
    expect(armed).toBeGreaterThan(0)
    await act(async () => root?.unmount())
    root = null
    expect(vi.getTimerCount()).toBeLessThan(armed)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(8_000)
    })
    expect(host.textContent).not.toContain(AI_DETECT_TIMEOUT_COPY)
  })

  it('a detect that resolves before the deadline shows the tool and drops the timer', async () => {
    vi.useFakeTimers()
    const doc = installRendererDom()
    let resolveDetect: (found: AiCliFound[]) => void = () => undefined
    vi.stubGlobal('window', {
      ...(window as unknown as Record<string, unknown>),
      toto: {
        aiClisDetect: () => new Promise<AiCliFound[]>((resolve) => { resolveDetect = resolve }),
        aiClisConnect: vi.fn()
      }
    })
    const host = doc.createElement('div')
    doc.body.appendChild(host)
    root = createRoot(host as unknown as Element)
    await act(async () => {
      root?.render(createElement(AiConnectCard, { settings, patch: async () => ({}) as never, variant: 'onboarding' }))
    })
    expect(vi.getTimerCount()).toBeGreaterThan(0)
    await act(async () => {
      resolveDetect([f('claude-cli')])
      await Promise.resolve()
    })
    expect(host.textContent).toContain('claude-cli')
    expect(host.textContent).not.toContain(AI_DETECT_TIMEOUT_COPY)
    expect(vi.getTimerCount()).toBe(0)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(8_000)
    })
    expect(host.textContent).not.toContain(AI_DETECT_TIMEOUT_COPY)
  })

  it('Connect CLI replaces the timeout notice when the sweep returns a tool', async () => {
    vi.useFakeTimers()
    const doc = installRendererDom()
    const connect = vi.fn(async () => ({ found: [f('codex-cli')], selected: 'codex-cli' as const }))
    vi.stubGlobal('window', {
      ...(window as unknown as Record<string, unknown>),
      toto: { aiClisDetect: () => new Promise<AiCliFound[]>(() => undefined), aiClisConnect: connect }
    })
    const host = doc.createElement('div')
    doc.body.appendChild(host)
    root = createRoot(host as unknown as Element)
    await act(async () => {
      root?.render(createElement(AiConnectCard, { settings, patch: async () => ({}) as never, variant: 'onboarding' }))
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(8_000)
    })
    expect(host.textContent).toContain(AI_DETECT_TIMEOUT_COPY)
    const button = host.querySelectorAll('button').find((node) => node.textContent.includes('Connect CLI'))
    await act(async () => {
      button?.click()
      await Promise.resolve()
    })
    expect(connect).toHaveBeenCalledTimes(1)
    expect(host.textContent).toContain('codex-cli')
    expect(host.textContent).not.toContain(AI_DETECT_TIMEOUT_COPY)
  })

  it('a failed connect shows one failure line and returns the button', async () => {
    vi.useFakeTimers()
    const doc = installRendererDom()
    const connect = vi.fn(async () => {
      throw new Error('boom')
    })
    let resolveDetect: (found: AiCliFound[]) => void = () => undefined
    vi.stubGlobal('window', {
      ...(window as unknown as Record<string, unknown>),
      toto: {
        aiClisDetect: () => new Promise<AiCliFound[]>((resolve) => { resolveDetect = resolve }),
        aiClisConnect: connect
      }
    })
    const host = doc.createElement('div')
    doc.body.appendChild(host)
    root = createRoot(host as unknown as Element)
    await act(async () => {
      root?.render(createElement(AiConnectCard, { settings, patch: async () => ({}) as never, variant: 'settings' }))
    })
    const button = host.querySelectorAll('button').find((node) => node.textContent.includes('Connect CLI'))
    await act(async () => {
      button?.click()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(connect).toHaveBeenCalledTimes(1)
    expect(host.querySelector('[role="status"]')?.textContent).toBe('Could not connect.')
    await act(async () => {
      resolveDetect([f('claude-cli', { label: 'Claude Code', signedIn: true })])
      await Promise.resolve()
    })
    expect(host.querySelector('[role="status"]')?.textContent).toBe('Could not connect.')
    expect(host.textContent).toContain('Connect CLI')
    expect(host.textContent).not.toContain('Connecting…')
    expect(button?.getAttribute('aria-busy')).toBe('false')
  })

  it('Connect CLI shows Connecting, then Connected on the status line', async () => {
    vi.useFakeTimers()
    const doc = installRendererDom()
    let release: (value: { found: AiCliFound[]; selected: null }) => void = () => undefined
    let resolveDetect: (found: AiCliFound[]) => void = () => undefined
    const connect = vi.fn(
      () =>
        new Promise<{ found: AiCliFound[]; selected: null }>((resolve) => {
          release = resolve
        })
    )
    vi.stubGlobal('window', {
      ...(window as unknown as Record<string, unknown>),
      toto: {
        aiClisDetect: () => new Promise<AiCliFound[]>((resolve) => { resolveDetect = resolve }),
        aiClisConnect: connect
      }
    })
    const host = doc.createElement('div')
    doc.body.appendChild(host)
    root = createRoot(host as unknown as Element)
    await act(async () => {
      root?.render(createElement(AiConnectCard, { settings, patch: async () => ({}) as never, variant: 'onboarding' }))
    })
    const button = host.querySelectorAll('button').find((node) => node.textContent.includes('Connect CLI'))
    await act(async () => {
      button?.click()
      await Promise.resolve()
    })
    expect(connect).toHaveBeenCalledTimes(1)
    expect(button?.getAttribute('aria-busy')).toBe('true')
    expect(button?.textContent).toBe('Connecting…')
    expect(host.querySelector('[role="status"]')?.textContent).toBe('Connecting…')
    await act(async () => {
      release({
        found: [f('cursor-cli', { askProvider: null, label: 'Cursor', signedIn: true })],
        selected: null
      })
      await Promise.resolve()
    })
    expect(button?.getAttribute('aria-busy')).toBe('false')
    expect(button?.textContent).toBe('Connect CLI')
    expect(host.querySelector('[role="status"]')?.textContent).toBe('Connected')
    const labels = [...host.querySelectorAll('button')].map((node) => node.textContent)
    expect(labels).not.toContain('Use')
    await act(async () => {
      resolveDetect([])
      await Promise.resolve()
    })
    expect(host.querySelector('[role="status"]')?.textContent).toBe('Connected')
    expect(host.textContent).toContain('Cursor')
  })

  it('an empty sweep passed after mount cancels the detect timeout', async () => {
    vi.useFakeTimers()
    const doc = installRendererDom()
    const detect = vi.fn(() => new Promise<AiCliFound[]>(() => undefined))
    vi.stubGlobal('window', {
      ...(window as unknown as Record<string, unknown>),
      toto: { aiClisDetect: detect, aiClisConnect: vi.fn() }
    })
    const host = doc.createElement('div')
    doc.body.appendChild(host)
    root = createRoot(host as unknown as Element)
    const view = (initialFound?: AiCliFound[]): ReturnType<typeof createElement> =>
      createElement(AiConnectCard, {
        settings,
        patch: async () => ({}) as never,
        variant: 'onboarding',
        initialFound
      })
    await act(async () => {
      root?.render(view())
    })
    expect(host.textContent).not.toContain(AI_DETECT_TIMEOUT_COPY)
    await act(async () => {
      root?.render(view([]))
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(8_000)
    })
    expect(host.textContent).not.toContain(AI_DETECT_TIMEOUT_COPY)
    expect(detect.mock.calls.length).toBeGreaterThan(0)
  })

  it('a new initialFound array with the same tools does not restart detection', async () => {
    vi.useFakeTimers()
    const doc = installRendererDom()
    const detect = vi.fn(() => new Promise<AiCliFound[]>(() => undefined))
    vi.stubGlobal('window', {
      ...(window as unknown as Record<string, unknown>),
      toto: { aiClisDetect: detect, aiClisConnect: vi.fn() }
    })
    const host = doc.createElement('div')
    doc.body.appendChild(host)
    root = createRoot(host as unknown as Element)
    const props = (): {
      settings: typeof settings
      patch: () => Promise<never>
      variant: 'onboarding'
      initialFound: AiCliFound[]
    } => ({
      settings,
      patch: async () => ({}) as never,
      variant: 'onboarding',
      initialFound: [f('claude-cli')]
    })
    await act(async () => {
      root?.render(createElement(AiConnectCard, props()))
    })
    expect(detect).toHaveBeenCalledTimes(1)
    expect(host.textContent).toContain('claude-cli')
    await act(async () => {
      root?.render(createElement(AiConnectCard, props()))
    })
    expect(detect).toHaveBeenCalledTimes(1)
    expect(host.textContent).toContain('claude-cli')
    expect(host.textContent).not.toContain(AI_DETECT_TIMEOUT_COPY)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(8_000)
    })
    expect(detect).toHaveBeenCalledTimes(1)
    expect(host.textContent).toContain('claude-cli')
    expect(host.textContent).not.toContain(AI_DETECT_TIMEOUT_COPY)
  })

  it('Connect before the deadline is not replaced by the detect timeout', async () => {
    vi.useFakeTimers()
    const doc = installRendererDom()
    const connect = vi.fn(async () => ({ found: [f('gemini-cli')], selected: 'gemini-cli' as const }))
    vi.stubGlobal('window', {
      ...(window as unknown as Record<string, unknown>),
      toto: { aiClisDetect: () => new Promise<AiCliFound[]>(() => undefined), aiClisConnect: connect }
    })
    const host = doc.createElement('div')
    doc.body.appendChild(host)
    root = createRoot(host as unknown as Element)
    await act(async () => {
      root?.render(createElement(AiConnectCard, { settings, patch: async () => ({}) as never, variant: 'onboarding' }))
    })
    expect(vi.getTimerCount()).toBeGreaterThan(0)
    const button = host.querySelectorAll('button').find((node) => node.textContent.includes('Connect CLI'))
    await act(async () => {
      button?.click()
      await Promise.resolve()
    })
    expect(host.textContent).toContain('gemini-cli')
    await act(async () => {
      await vi.advanceTimersByTimeAsync(8_000)
    })
    expect(host.textContent).toContain('gemini-cli')
    expect(host.textContent).not.toContain(AI_DETECT_TIMEOUT_COPY)
  })
})

describe('Gemini CLI row while the lockdown check is unrecorded', () => {
  it('shows Not available yet and does not offer Use', () => {
    const html = renderToStaticMarkup(
      createElement(AiConnectCard, {
        settings,
        patch: async () => ({}) as never,
        variant: 'settings',
        initialFound: [f('gemini-cli', { label: 'Gemini CLI' })]
      })
    )
    expect(html).toContain('Gemini CLI')
    expect(html).toContain('Not available yet')
    expect(html.replace(/\s+/g, '')).not.toContain('>Use</button>')
  })

  it('does not offer install while the row is held, even when the binary is missing', () => {
    const html = renderToStaticMarkup(
      createElement(AiConnectCard, {
        settings,
        patch: async () => ({}) as never,
        variant: 'settings',
        initialFound: [f('gemini-cli', { label: 'Gemini CLI', installed: false, signedIn: false })]
      })
    )
    expect(html).toContain('Not installed')
    expect(html).not.toContain('Not available yet')
    expect(html).not.toContain('How to install')
    expect(html.replace(/\s+/g, '')).not.toContain('>Use</button>')
  })

  it('stays Not available yet when Gemini was already selected', () => {
    const html = renderToStaticMarkup(
      createElement(AiConnectCard, {
        settings: { ...settings, lastClickedCli: 'gemini-cli', cliConnected: { 'gemini-cli': true } },
        patch: async () => ({}) as never,
        variant: 'settings',
        initialFound: [f('gemini-cli', { label: 'Gemini CLI' })]
      })
    )
    expect(html).toContain('Not available yet')
    expect(html).not.toContain('Ready')
    expect(html.replace(/\s+/g, '')).not.toContain('>Use</button>')
  })

  it('shows the same unavailable state on the onboarding row', () => {
    const html = renderToStaticMarkup(
      createElement(AiConnectCard, {
        settings,
        patch: async () => ({}) as never,
        variant: 'onboarding',
        initialFound: [f('gemini-cli', { label: 'Gemini CLI' })]
      })
    )
    expect(html).toContain('Not available yet')
    expect(html.replace(/\s+/g, '')).not.toContain('>Use</button>')
  })

  it('keeps Claude Code usable on the same card', () => {
    const html = renderToStaticMarkup(
      createElement(AiConnectCard, {
        settings,
        patch: async () => ({}) as never,
        variant: 'settings',
        initialFound: [f('claude-cli', { label: 'Claude Code' }), f('gemini-cli', { label: 'Gemini CLI' })]
      })
    )
    const claudeAt = html.indexOf('data-ai-cli="claude-cli"')
    const geminiAt = html.indexOf('data-ai-cli="gemini-cli"')
    expect(claudeAt).toBeGreaterThan(-1)
    expect(geminiAt).toBeGreaterThan(claudeAt)
    const claude = html.slice(claudeAt, geminiAt).replace(/\s+/g, '')
    const gemini = html.slice(geminiAt).replace(/\s+/g, '')
    expect(claude).toContain('Connected')
    expect(claude).toContain('data-selected="true"')
    expect(claude).not.toContain('>Use</button>')
    expect(gemini).toContain('Notavailableyet')
    expect(gemini).not.toContain('>Use</button>')
    expect(gemini).not.toContain('>Ready<')
  })
})
