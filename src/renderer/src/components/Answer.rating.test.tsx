import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('./Markdown', () => ({
  Markdown: ({ children }: { children: string }) => children
}))
vi.mock('./AgentStatus', () => ({
  AgentStatus: () => null
}))
vi.mock('./ArtifactChips', () => ({
  ArtifactChips: () => null,
  saveNoteForTurn: vi.fn(async () => ({ refetch: false }))
}))
vi.mock('./LinkFailureNotice', () => ({
  LinkFailureNotice: () => null
}))
vi.mock('./OtherModeNote', () => ({
  OtherModeNote: () => null
}))
vi.mock('./KeepOpenButton', () => ({
  KeepOpenButton: () => null,
  KeepOpenMenuContext: {
    Provider: ({ children }: { children?: ReactNode }) => children ?? null
  }
}))

import { Answer } from './Answer'
import { saveNoteForTurn } from './ArtifactChips'
import { setOnboardingDemoActive } from '../lib/onboarding-demo-guard'

class MiniEvent {
  type: string
  target: MiniNode
  currentTarget: MiniNode
  bubbles = true
  cancelable = true
  defaultPrevented = false
  stopped = false
  key = ''
  button = 0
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

  get nodeValue(): string | null {
    return this.nodeType === 3 || this.nodeType === 8 ? this.text : null
  }

  set nodeValue(value: string | null) {
    this.text = value ?? ''
  }

  get firstChild(): MiniNode | null {
    return this.childNodes[0] ?? null
  }

  get lastChild(): MiniNode | null {
    return this.childNodes[this.childNodes.length - 1] ?? null
  }

  get nextSibling(): MiniNode | null {
    const kids = this.parentNode?.childNodes
    if (!kids) return null
    const at = kids.indexOf(this)
    return at >= 0 ? (kids[at + 1] ?? null) : null
  }

  get previousSibling(): MiniNode | null {
    const kids = this.parentNode?.childNodes
    if (!kids) return null
    const at = kids.indexOf(this)
    return at > 0 ? kids[at - 1] : null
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

  replaceChild<T extends MiniNode>(next: T, prev: MiniNode): T {
    const at = this.childNodes.indexOf(prev)
    if (at < 0) throw new Error('replaceChild')
    next.parentNode?.removeChild(next)
    next.parentNode = this
    prev.parentNode = null
    this.childNodes[at] = next
    return next
  }

  remove(): void {
    this.parentNode?.removeChild(this)
  }

  contains(node: MiniNode | null): boolean {
    let current: MiniNode | null = node
    while (current) {
      if (current === this) return true
      current = current.parentNode
    }
    return false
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
    this.dispatch('click')
  }

  dispatch(type: string, key = ''): void {
    const event = new MiniEvent(type, this)
    event.key = key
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
    const eq = body.indexOf('=')
    if (eq < 0) return node.hasAttribute(body)
    const name = body.slice(0, eq)
    const raw = body.slice(eq + 1).replace(/^["']|["']$/g, '')
    return node.getAttribute(name) === raw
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
    navigator: { platform: 'MacIntel', userAgent: 'test', clipboard: { writeText: vi.fn(async () => undefined) } },
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    requestAnimationFrame: (fn: () => void) => setTimeout(fn, 0),
    cancelAnimationFrame: (id: number) => clearTimeout(id),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    innerWidth: 800,
    innerHeight: 600
  }
  Object.assign(doc, { defaultView: windowLike })
  vi.stubGlobal('document', doc)
  vi.stubGlobal('window', windowLike)
  vi.stubGlobal('HTMLElement', MiniNode)
  vi.stubGlobal('Element', MiniNode)
  vi.stubGlobal('Node', MiniNode)
  vi.stubGlobal('SVGElement', MiniNode)
  vi.stubGlobal('navigator', windowLike.navigator)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  return doc
}

function button(host: MiniNode, label: string): MiniNode {
  const found = host.querySelectorAll('button').find((node) => node.getAttribute('aria-label') === label)
  expect(found, label).toBeTruthy()
  return found!
}

function buttonText(host: MiniNode, label: string): MiniNode {
  const found = host.querySelectorAll('button').find((node) => node.textContent.includes(label))
  expect(found, label).toBeTruthy()
  return found!
}

describe('Answer selected thumb (MF-3)', () => {
  let root: Root | null = null

  afterEach(() => {
    const current = root
    root = null
    if (current) {
      try {
        act(() => current.unmount())
      } catch {
        // A commit that throws leaves the root mid-work; the next test installs a fresh document.
      }
    }
    setOnboardingDemoActive(false)
    vi.unstubAllGlobals()
  })

  async function mount(
    answerFeedback: ReturnType<typeof vi.fn>,
    kind?: 'answer' | 'factcheck',
    actions?: { onRetry?: () => void; onGoDeeper?: () => void }
  ): Promise<MiniNode> {
    const doc = installRendererDom()
    const nextWindow = {
      ...(window as unknown as Record<string, unknown>),
      toto: { answerFeedback }
    }
    vi.stubGlobal('window', nextWindow)
    Object.assign(doc, { defaultView: nextWindow })
    const host = doc.createElement('div')
    doc.body.appendChild(host)
    root = createRoot(host as unknown as Element)
    await act(async () => {
      root?.render(
        <Answer
          text="The reply body."
          streaming={false}
          error={null}
          askId="ask-1"
          kind={kind}
          onRetry={actions?.onRetry ?? (() => undefined)}
          onGoDeeper={actions?.onGoDeeper ?? (() => undefined)}
        />
      )
    })
    return host
  }

  it('sets aria-pressed on the selected thumb and clears the other', async () => {
    const answerFeedback = vi.fn(async () => undefined)
    const host = await mount(answerFeedback)

    await act(async () => {
      button(host, 'Good answer').click()
    })
    expect(button(host, 'Good answer').getAttribute('aria-pressed')).toBe('true')
    expect(button(host, 'Bad answer').getAttribute('aria-pressed')).toBe('false')
    expect(answerFeedback).toHaveBeenCalledTimes(1)
    expect(answerFeedback).toHaveBeenCalledWith({ rating: 'up', kind: 'answer', askId: 'ask-1' })

    await act(async () => {
      button(host, 'Bad answer').click()
    })
    expect(button(host, 'Good answer').getAttribute('aria-pressed')).toBe('false')
    expect(button(host, 'Bad answer').getAttribute('aria-pressed')).toBe('true')
    expect(answerFeedback).toHaveBeenLastCalledWith({ rating: 'down', kind: 'answer', askId: 'ask-1' })
  })

  it('keeps the selected thumb pressed when it is chosen again', async () => {
    const answerFeedback = vi.fn(async () => undefined)
    const host = await mount(answerFeedback)
    await act(async () => {
      button(host, 'Good answer').click()
    })
    await act(async () => {
      button(host, 'Good answer').click()
    })
    expect(button(host, 'Good answer').getAttribute('aria-pressed')).toBe('true')
    expect(button(host, 'Bad answer').getAttribute('aria-pressed')).toBe('false')
    expect(answerFeedback).toHaveBeenCalledTimes(2)
  })

  it('rates a fact-check without leaving the other thumb pressed', async () => {
    const answerFeedback = vi.fn(async () => undefined)
    const host = await mount(answerFeedback, 'factcheck')
    await act(async () => {
      button(host, 'Bad answer').click()
    })
    expect(button(host, 'Bad answer').getAttribute('aria-pressed')).toBe('true')
    expect(button(host, 'Good answer').getAttribute('aria-pressed')).toBe('false')
    expect(answerFeedback).toHaveBeenCalledWith({ rating: 'down', kind: 'factcheck', askId: 'ask-1' })
  })

  it('refuses a rating while the onboarding demo is on screen', async () => {
    setOnboardingDemoActive(true)
    const answerFeedback = vi.fn(async () => undefined)
    const host = await mount(answerFeedback)
    await act(async () => {
      button(host, 'Good answer').click()
    })
    expect(button(host, 'Good answer').getAttribute('aria-pressed')).toBe('false')
    expect(button(host, 'Bad answer').getAttribute('aria-pressed')).toBe('false')
    expect(answerFeedback).not.toHaveBeenCalled()
  })

  it('opens the secondary menu and closes it on Escape', async () => {
    const host = await mount(vi.fn(async () => undefined))
    const trigger = host.querySelector('[aria-haspopup="menu"]')
    expect(trigger).toBeTruthy()
    expect(trigger!.getAttribute('aria-expanded')).toBe('false')
    await act(async () => {
      trigger!.click()
    })
    expect(trigger!.getAttribute('aria-expanded')).toBe('true')
    const menu = host.querySelector('[role="menu"]')
    expect(menu).toBeTruthy()
    expect(menu!.hasAttribute('hidden')).toBe(false)
    await act(async () => {
      menu!.dispatch('keydown', 'Escape')
    })
    expect(trigger!.getAttribute('aria-expanded')).toBe('false')
    expect(menu!.hasAttribute('hidden')).toBe(true)
  })

  it('starts closed, moves with arrow keys, and closes on a second press', async () => {
    const host = await mount(vi.fn(async () => undefined))
    const trigger = host.querySelector('[aria-haspopup="menu"]')
    const menu = host.querySelector('[role="menu"]')
    expect(trigger).toBeTruthy()
    expect(menu).toBeTruthy()
    expect(trigger!.getAttribute('aria-expanded')).toBe('false')
    expect(menu!.hasAttribute('hidden')).toBe(true)

    await act(async () => {
      trigger!.click()
    })
    const items = menu!.querySelectorAll('button')
    expect(items.length).toBeGreaterThan(1)
    expect(menu!.contains(host.ownerDocument.activeElement)).toBe(true)

    await act(async () => {
      menu!.dispatch('keydown', 'ArrowDown')
    })
    expect(host.ownerDocument.activeElement).toBe(items[1])

    await act(async () => {
      menu!.dispatch('keydown', 'ArrowUp')
    })
    expect(host.ownerDocument.activeElement).toBe(items[0])

    await act(async () => {
      trigger!.click()
    })
    expect(trigger!.getAttribute('aria-expanded')).toBe('false')
    expect(menu!.hasAttribute('hidden')).toBe(true)
  })

  it('runs Retry and Go deeper from the menu without clearing a rating', async () => {
    const onRetry = vi.fn()
    const onGoDeeper = vi.fn()
    const answerFeedback = vi.fn(async () => undefined)
    const host = await mount(answerFeedback, 'answer', { onRetry, onGoDeeper })
    await act(async () => {
      button(host, 'Good answer').click()
    })
    const trigger = host.querySelector('[aria-haspopup="menu"]')
    expect(trigger).toBeTruthy()
    await act(async () => {
      trigger!.click()
    })
    await act(async () => {
      buttonText(host, 'Retry').click()
    })
    expect(onRetry).toHaveBeenCalledTimes(1)
    expect(onGoDeeper).not.toHaveBeenCalled()
    expect(button(host, 'Good answer').getAttribute('aria-pressed')).toBe('true')
    expect(trigger!.getAttribute('aria-expanded')).toBe('false')

    await act(async () => {
      trigger!.click()
    })
    await act(async () => {
      buttonText(host, 'Go deeper').click()
    })
    expect(onGoDeeper).toHaveBeenCalledTimes(1)
    expect(button(host, 'Good answer').getAttribute('aria-pressed')).toBe('true')
  })

  it('saves the note from the menu', async () => {
    vi.mocked(saveNoteForTurn).mockClear()
    const host = await mount(vi.fn(async () => undefined))
    const trigger = host.querySelector('[aria-haspopup="menu"]')
    expect(trigger).toBeTruthy()
    await act(async () => {
      trigger!.click()
    })
    await act(async () => {
      buttonText(host, 'Save note').click()
    })
    expect(saveNoteForTurn).toHaveBeenCalledTimes(1)
    expect(vi.mocked(saveNoteForTurn).mock.calls[0]?.[1]).toMatchObject({
      askId: 'ask-1',
      answer: 'The reply body.'
    })
  })

  // A sealed note gets no file row (refetch false), and the menu closes on the click.
  it('says outside the closed menu that the note was saved', async () => {
    const host = await mount(vi.fn(async () => undefined))
    const menu = host.querySelector('[role="menu"]')!
    const status = (): string =>
      host
        .querySelectorAll('[role="status"]')
        .filter((node) => !menu.contains(node))
        .map((node) => node.textContent)
        .join('')
    expect(status()).not.toContain('Note saved')

    await act(async () => {
      host.querySelector('[aria-haspopup="menu"]')!.click()
    })
    await act(async () => {
      buttonText(host, 'Save note').click()
    })

    expect(menu.hasAttribute('hidden')).toBe(true)
    expect(status()).toContain('Note saved')
  })
})
