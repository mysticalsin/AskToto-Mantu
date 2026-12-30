import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { provisionalOnboardingSettings } from '../../lib/onboarding-boot'
import { NavigationGuardService } from '../../lib/navigation-guard'
import { ONBOARDING_RESUME_SETUP_KEY } from '../../components/OnboardingScreenSetup'
import { Settings } from './SettingsRoot'

type Stored = ReturnType<typeof provisionalOnboardingSettings>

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
  style: { setProperty: (name: string, value: string) => void; getPropertyValue: (name: string) => string } & Record<
    string,
    string
  >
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
        this.className = this.className
          .split(/\s+/)
          .filter((token) => token && !drop.has(token))
          .join(' ')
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

  getContext(): null {
    return null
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

  querySelector(selector: string): MiniNode | null {
    return this.querySelectorAll(selector)[0] ?? null
  }

  querySelectorAll(selector: string): MiniNode[] {
    const parts = selector
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean)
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
    const parts = selector
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean)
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

describe('Replay onboarding clears the setup resume marker first', () => {
  let root: Root | null = null

  afterEach(() => {
    act(() => root?.unmount())
    root = null
    vi.unstubAllGlobals()
  })

  /** Settings on its About page, with the Replay button. `answer` holds back the save when a case needs that. */
  async function mountReplay(answer?: (settings: Stored) => Promise<Stored>) {
    const doc = installRendererDom()
    const storage = window.localStorage
    storage.setItem(ONBOARDING_RESUME_SETUP_KEY, '1')
    const markerAtEnter: Array<string | null> = []
    const settings = provisionalOnboardingSettings()
    const guard = new NavigationGuardService()
    guard.subscribe(() => {
      const pending = guard.current()
      if (pending) guard.choose('save', pending.id)
    })
    const patch = vi.fn(async () => ({ ...settings, onboardingDone: false }))
    const setSettings = vi.fn(() => answer?.(settings) ?? Promise.resolve({ ...settings, onboardingDone: false }))
    const toto: Record<string, unknown> = {
      setSettings,
      onboardingEnter: () => {
        markerAtEnter.push(storage.getItem(ONBOARDING_RESUME_SETUP_KEY))
      },
      quit: vi.fn(),
      signOut: vi.fn()
    }
    ;(window as unknown as { toto: unknown }).toto = new Proxy(toto, {
      get(current, prop, receiver) {
        if (typeof prop !== 'string') return Reflect.get(current, prop, receiver)
        if (prop in current) return Reflect.get(current, prop, receiver)
        const fn = prop.startsWith('on') ? vi.fn(() => () => undefined) : vi.fn(() => new Promise(() => undefined))
        current[prop] = fn
        return fn
      }
    })
    const host = doc.createElement('div')
    doc.body.appendChild(host)
    root = createRoot(host as unknown as Element)
    await act(async () => {
      root?.render(
        createElement(Settings, {
          settings,
          refreshSettings: async () => undefined,
          patch,
          saveKey: async () => undefined,
          recoverEncryptedProfile: async () => ({ ok: true }) as never,
          clearKey: async () => undefined,
          testKey: async () => ({ ok: true }) as never,
          navigationGuard: guard,
          initialTab: 'about',
          onClose: () => undefined
        })
      )
    })
    const replay = host.querySelectorAll('button').find((node) => node.textContent.includes('Replay onboarding'))
    expect(replay).toBeTruthy()
    return { replay, markerAtEnter, patch, setSettings }
  }

  it('saves past the page, so the page does not redraw, and clears the resume marker before onboardingEnter', async () => {
    const { replay, markerAtEnter, patch, setSettings } = await mountReplay()
    await act(async () => {
      replay?.click()
      await Promise.resolve()
    })
    expect(markerAtEnter).toEqual([null])
    // `patch` applies the value to this page, whose redraw calls main after main has handed over to a new window.
    expect(patch).not.toHaveBeenCalled()
    expect(setSettings).toHaveBeenCalledWith({ onboardingDone: false })
  })

  it('starts set-up although Settings was closed while the save was on its way', async () => {
    let saved = (): void => undefined
    const { replay, markerAtEnter, setSettings } = await mountReplay(
      (settings) =>
        new Promise((resolve) => {
          saved = () => resolve({ ...settings, onboardingDone: false })
        })
    )
    await act(async () => {
      replay?.click()
      await Promise.resolve()
    })
    await vi.waitFor(() => expect(setSettings).toHaveBeenCalled())
    act(() => root?.unmount())
    root = null
    await act(async () => {
      saved()
      await Promise.resolve()
    })
    expect(markerAtEnter).toEqual([null])
  })
})
