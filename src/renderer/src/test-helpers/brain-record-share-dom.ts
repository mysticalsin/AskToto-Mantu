/** DOM stand-in for the brain record share tests. Vitest's environment is node. */
import { createElement, type ReactElement } from 'react'
import type { BrainStructureView } from '@shared/brain-structure'
import { AccountEntitySchema, DealEntitySchema, PersonEntitySchema, type BrainRead } from '@shared/brain'
import { BrainRecordPage, type BrainRecordRef } from '../components/BrainRecordPage'

export const PREVIEW_LINE = 'Ada Quarry\nHarbor lead'

export function view(over: Partial<BrainStructureView> = {}): BrainStructureView {
  return { ok: true, line: PREVIEW_LINE, items: [], progress: '', ...over }
}

export function brain(people = true): BrainRead {
  return {
    index: {},
    graph: {},
    people: people ? [PersonEntitySchema.parse({ id: 'ada-quarry', name: 'Ada Quarry' })] : [],
    accounts: [AccountEntitySchema.parse({ id: 'acme-corp', name: 'Acme Corp' })],
    deals: [DealEntitySchema.parse({ id: 'latam-sap', name: 'Latam Sap' })],
    meetings: []
  } as unknown as BrainRead
}

export function pageElement(ref: BrainRecordRef, data = brain()): ReactElement {
  return createElement(BrainRecordPage, {
    recordRef: ref,
    data,
    recentMerge: null,
    onOpenRecord: () => undefined,
    onRefresh: async () => undefined,
    onError: () => undefined,
    onMerged: () => undefined
  })
}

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

export class MiniNode {
  nodeType = 1
  nodeName: string
  tagName: string
  childNodes: MiniNode[] = []
  parentNode: MiniNode | null = null
  ownerDocument: MiniDoc
  namespaceURI: string | null
  style: { setProperty: (name: string, value: string) => void; getPropertyValue: (name: string) => string }
  attributes = new Map<string, string>()
  className = ''
  classList = { length: 0, add: () => undefined, remove: () => undefined, contains: () => false }
  text = ''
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

  // React reads and marks the options of a <select>.
  get options(): MiniNode[] {
    return this.childNodes.filter((child) => child.nodeName === 'OPTION')
  }

  get disabled(): boolean {
    return this.hasAttribute('disabled')
  }

  set disabled(value: boolean) {
    if (value) this.setAttribute('disabled', '')
    else this.removeAttribute('disabled')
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
    if (this.disabled) return
    this.dispatch('click')
  }

  press(key: string, held: Record<string, unknown> = {}): void {
    const event = new MiniEvent('keydown', this)
    event.key = key
    Object.assign(event, held)
    let node: MiniNode | null = this
    while (node) {
      event.currentTarget = node
      for (const fn of [...(node.listeners.get('keydown') ?? [])]) fn(event)
      if (event.stopped) break
      node = node.parentNode
    }
  }

  contains(node: MiniNode | null): boolean {
    let current = node
    while (current) {
      if (current === this) return true
      current = current.parentNode
    }
    return false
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

  querySelector(selector: string): MiniNode | null {
    const role = /\[role="([^"]+)"\]/.exec(selector)?.[1]
    if (!role) return null
    const walk = (node: MiniNode): MiniNode | null => {
      if (node.getAttribute('role') === role) return node
      for (const child of node.childNodes) {
        const hit = walk(child)
        if (hit) return hit
      }
      return null
    }
    return walk(this)
  }
}

class MiniDoc extends MiniNode {
  nodeType = 9
  documentElement: MiniNode
  body: MiniNode
  activeElement: MiniNode | null = null
  defaultView: unknown

  constructor() {
    super(null as unknown as MiniDoc, '#document')
    this.ownerDocument = this
    this.documentElement = new MiniNode(this, 'html')
    this.body = new MiniNode(this, 'body')
    this.appendChild(this.documentElement)
    this.documentElement.appendChild(this.body)
    this.defaultView = null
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

export function installDocument(): MiniDoc {
  const doc = new MiniDoc()
  const windowLike = {
    document: doc,
    HTMLElement: MiniNode,
    HTMLIFrameElement: class HTMLIFrameElement {},
    Element: MiniNode,
    Node: MiniNode,
    SVGElement: MiniNode,
    matchMedia: () => ({
      matches: false,
      media: '',
      addEventListener: () => undefined,
      removeEventListener: () => undefined
    }),
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    requestAnimationFrame: (fn: () => void) => {
      fn()
      return 1
    },
    cancelAnimationFrame: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    setTimeout,
    clearTimeout
  }
  doc.defaultView = windowLike
  Object.assign(globalThis, {
    document: doc,
    window: windowLike,
    HTMLElement: MiniNode,
    Element: MiniNode,
    Node: MiniNode,
    IS_REACT_ACT_ENVIRONMENT: true
  })
  return doc
}

export function button(root: MiniNode, label: string): MiniNode | null {
  if (root.nodeName === 'BUTTON' && root.textContent.trim() === label) return root
  for (const child of root.childNodes) {
    const hit = button(child, label)
    if (hit) return hit
  }
  return null
}
