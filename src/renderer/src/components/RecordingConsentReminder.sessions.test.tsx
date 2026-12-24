import { act, createElement, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RecordingConsentReminder } from './RecordingConsentReminder'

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
  private listeners = new Map<string, Set<(event: MiniEvent) => void>>()

  constructor(doc: MiniDoc, name: string, namespace: string | null = null) {
    this.ownerDocument = doc
    this.nodeName = name.toUpperCase()
    this.tagName = this.nodeName
    this.namespaceURI = namespace
  }

  get textContent(): string {
    if (!this.childNodes) throw new Error(`no childNodes on ${this.nodeName}`)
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

  set title(value: string) {
    this.setAttribute('title', value)
  }

  get title(): string {
    return this.getAttribute('title') ?? ''
  }

  click(): void {
    this.dispatch('click')
  }

  press(key: string): void {
    const event = new MiniEvent('keydown', this)
    event.key = key
    let node: MiniNode | null = this
    while (node) {
      event.currentTarget = node
      for (const fn of [...(node.listeners.get('keydown') ?? [])]) fn(event)
      if (event.stopped) break
      node = node.parentNode
    }
  }

  dispatch(type: string): void {
    const event = new MiniEvent(type, this)
    let node: MiniNode | null = this
    while (node) {
      event.currentTarget = node
      for (const fn of node.listeners.get(type) ?? []) fn(event)
      if (event.stopped) break
      node = node.parentNode
    }
  }

  getRootNode(): MiniNode {
    return this.parentNode ? this.parentNode.getRootNode() : this
  }

  contains(node: MiniNode | null): boolean {
    let current = node
    while (current) {
      if (current === this) return true
      current = current.parentNode
    }
    return false
  }

  /** Here every focus counts as keyboard focus. */
  querySelector(selector: string): MiniNode | null {
    const active = this.ownerDocument.activeElement
    return selector === ':focus-visible' && active && this.contains(active) ? active : null
  }

  query(label: string): MiniNode | null {
    if (this.getAttribute('aria-label') === label) return this
    for (const child of this.childNodes) {
      const found = child.query(label)
      if (found) return found
    }
    return null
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
  key = ''
  shiftKey = false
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

  querySelector(selector: string): MiniNode | null {
    const title = selector.includes('Stop meeting') ? '' : 'Start listening'
    const want = selector.includes('Start listening') ? 'Start listening' : title
    const find = (node: MiniNode): MiniNode | null => {
      if (want && node.getAttribute('title') === want) return node
      for (const child of node.childNodes) {
        const hit = find(child)
        if (hit) return hit
      }
      return null
    }
    return find(this)
  }

  createComment(text: string): MiniNode {
    const node = new MiniNode(this, '#comment')
    node.nodeType = 8
    node.text = text
    return node
  }
}

function installDocument(): MiniDoc {
  const doc = new MiniDoc()
  const windowLike = {
    document: doc,
    HTMLElement: MiniNode,
    HTMLIFrameElement: class HTMLIFrameElement {},
    Element: MiniNode,
    Node: MiniNode,
    SVGElement: MiniNode,
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    requestAnimationFrame: (fn: () => void) => setTimeout(fn, 0),
    cancelAnimationFrame: (id: number) => clearTimeout(id),
    addEventListener: () => undefined,
    removeEventListener: () => undefined
  }
  Object.assign(doc, { defaultView: windowLike })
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

const handlers = {
  onAcknowledge: () => undefined,
  onDecline: () => undefined,
  onCancel: () => undefined
}

function Sessions(): JSX.Element {
  const [listening, setListening] = useState(true)
  const [requireIndicator, setRequireIndicator] = useState(false)
  const [lastReminderAt, setLastReminderAt] = useState(0)
  return createElement(
    'div',
    null,
    createElement('button', {
      type: 'button',
      'aria-label': 'Stop capture',
      onClick: () => setListening(false)
    }),
    createElement('button', {
      type: 'button',
      'aria-label': 'Start capture',
      onClick: () => {
        setRequireIndicator(true)
        setListening(true)
      }
    }),
    createElement(RecordingConsentReminder, {
      listening,
      requested: false,
      requireIndicator,
      lastReminderAt,
      startFailed: false,
      ...handlers,
      onReminderSeen: () => setLastReminderAt(Date.now())
    })
  )
}

describe('recording consent across two capture sessions', () => {
  let root: Root | null = null

  afterEach(() => {
    act(() => root?.unmount())
    root = null
  })

  it('shows the required indicator on a later capture that skips the pre-capture wait', async () => {
    const doc = installDocument()
    const host = doc.createElement('div')
    doc.body.appendChild(host)
    root = createRoot(host as unknown as Element)
    await act(async () => {
      root?.render(createElement(Sessions))
    })
    expect(host.textContent).toContain('Métis is listening')
    await act(async () => {
      host.query('Dismiss')?.click()
    })
    expect(host.textContent).not.toContain('Métis is listening')
    await act(async () => {
      host.query('Stop capture')?.click()
    })
    await act(async () => {
      host.query('Start capture')?.click()
    })
    expect(host.textContent).toContain('Métis is listening')
  })

  it('moves focus to Start listening before Dismiss unmounts the banner', async () => {
    const doc = installDocument()
    const host = doc.createElement('div')
    doc.body.appendChild(host)
    root = createRoot(host as unknown as Element)
    await act(async () => {
      root?.render(
        createElement(
          'div',
          null,
          createElement('button', { type: 'button', title: 'Start listening' }, 'Listen'),
          createElement(RecordingConsentReminder, {
            listening: true,
            requested: false,
            requireIndicator: false,
            lastReminderAt: 0,
            ...handlers
          })
        )
      )
    })
    expect(host.textContent).toContain('Métis is listening')
    await act(async () => {
      host.query('Dismiss')?.click()
    })
    expect(doc.activeElement?.getAttribute('title')).toBe('Start listening')
    expect(host.textContent).not.toContain('Métis is listening')
  })

  it('Escape dismisses a non-required reminder and moves focus to Start listening', async () => {
    const doc = installDocument()
    const host = doc.createElement('div')
    doc.body.appendChild(host)
    root = createRoot(host as unknown as Element)
    await act(async () => {
      root?.render(
        createElement(
          'div',
          null,
          createElement('button', { type: 'button', title: 'Start listening' }, 'Listen'),
          createElement(RecordingConsentReminder, {
            listening: true,
            requested: false,
            requireIndicator: false,
            lastReminderAt: 0,
            ...handlers
          })
        )
      )
    })
    const dismiss = host.query('Dismiss')
    expect(dismiss).toBeTruthy()
    await act(async () => {
      dismiss?.press('Escape')
    })
    expect(doc.activeElement?.getAttribute('title')).toBe('Start listening')
    expect(host.textContent).not.toContain('Métis is listening')
    expect(host.textContent).not.toContain('Recording')
  })

  async function renderRequired(doc: MiniDoc, host: MiniNode): Promise<void> {
    root = createRoot(host as unknown as Element)
    await act(async () => {
      root?.render(
        createElement(
          'div',
          null,
          createElement(RecordingConsentReminder, {
            listening: true,
            requested: false,
            requireIndicator: true,
            lastReminderAt: 0,
            ...handlers
          })
        )
      )
    })
    void doc
  }

  it('collapses the required indicator from its control and keeps a compact recording mark', async () => {
    const doc = installDocument()
    const host = doc.createElement('div')
    doc.body.appendChild(host)
    await renderRequired(doc, host)
    const collapse = host.query('Collapse')
    expect(collapse).toBeTruthy()
    expect(host.query('Dismiss')).toBeNull()
    collapse?.focus()
    expect(doc.activeElement?.getAttribute('aria-label')).toBe('Collapse')
    await act(async () => {
      collapse?.click()
    })
    expect(host.textContent).toContain('Recording')
    expect(host.textContent).not.toContain('Métis is listening')
    expect(doc.activeElement?.getAttribute('aria-label')).toBe('Recording')
  })

  it('is turned off by its own button, which is missing when the company keeps it on', async () => {
    const doc = installDocument()
    const host = doc.createElement('div')
    doc.body.appendChild(host)
    await renderRequired(doc, host)
    expect(host.textContent).not.toContain('Don’t show again')
    let turnedOff = 0
    await act(async () => {
      root?.render(
        createElement(RecordingConsentReminder, {
          listening: true,
          requested: false,
          requireIndicator: true,
          lastReminderAt: 0,
          ...handlers,
          onTurnOff: () => {
            turnedOff += 1
          }
        })
      )
    })
    const find = (node: MiniNode): MiniNode | null => {
      if (node.nodeName === 'BUTTON' && node.textContent === 'Don’t show again') return node
      for (const child of node.childNodes) {
        const hit = find(child)
        if (hit) return hit
      }
      return null
    }
    await act(async () => {
      find(host)?.click()
    })
    expect(turnedOff).toBe(1)
    expect(host.textContent).not.toContain('Métis is listening')
  })

  it('collapses the required indicator from Escape and keeps focus on the compact mark', async () => {
    const doc = installDocument()
    const host = doc.createElement('div')
    doc.body.appendChild(host)
    await renderRequired(doc, host)
    expect(host.textContent).toContain('Métis is listening')
    await act(async () => {
      host.query('Collapse')?.press('Escape')
    })
    expect(host.textContent).toContain('Recording')
    expect(host.textContent).not.toContain('Métis is listening')
    expect(doc.activeElement?.getAttribute('aria-label')).toBe('Recording')
  })

  it('hides the required indicator after 3 s, marks it seen once, and never re-arms on a new lastReminderAt', async () => {
    vi.useFakeTimers()
    try {
      const doc = installDocument()
      const host = doc.createElement('div')
      doc.body.appendChild(host)
      root = createRoot(host as unknown as Element)
      let seen = 0
      const ui = (lastReminderAt: number): ReturnType<typeof createElement> =>
        createElement(RecordingConsentReminder, {
          listening: true,
          requested: false,
          requireIndicator: true,
          lastReminderAt,
          ...handlers,
          onReminderSeen: () => {
            seen += 1
          }
        })
      await act(async () => {
        root?.render(ui(0))
      })
      expect(host.textContent).toContain('Métis is listening')
      expect(seen).toBe(0)
      await act(async () => {
        vi.advanceTimersByTime(2999)
      })
      expect(host.textContent).toContain('Métis is listening')
      expect(seen).toBe(0)
      await act(async () => {
        vi.advanceTimersByTime(1)
      })
      expect(host.textContent).not.toContain('Métis is listening')
      expect(seen).toBe(1)
      await act(async () => {
        root?.render(ui(Date.now()))
      })
      await act(async () => {
        vi.advanceTimersByTime(10_000)
      })
      expect(host.textContent).not.toContain('Métis is listening')
      expect(seen).toBe(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('waits while the pointer or the keyboard is on it, and goes three seconds after the pointer left', async () => {
    vi.useFakeTimers()
    try {
      const doc = installDocument()
      const host = doc.createElement('div')
      doc.body.appendChild(host)
      await renderRequired(doc, host)
      const after = (ms: number): Promise<void> => act(async () => void vi.advanceTimersByTime(ms))
      const button = host.query('Collapse')
      await act(async () => button?.dispatch('pointerover'))
      await after(5_900)
      expect(host.textContent).toContain('Métis is listening')
      await act(async () => button?.dispatch('pointerout'))
      await after(2_900)
      expect(host.textContent).toContain('Métis is listening')
      button?.focus()
      await after(9_000)
      expect(host.textContent).toContain('Métis is listening')
      doc.activeElement = null
      await after(3_000)
      expect(host.textContent).not.toContain('Métis is listening')
    } finally {
      vi.useRealTimers()
    }
  })

  it('leaves after three seconds when it was collapsed with the pointer on it', async () => {
    vi.useFakeTimers()
    try {
      const doc = installDocument()
      const host = doc.createElement('div')
      doc.body.appendChild(host)
      await renderRequired(doc, host)
      const collapse = host.query('Collapse')
      await act(async () => collapse?.dispatch('pointerover'))
      await act(async () => collapse?.click())
      expect(host.textContent).toBe('Recording')
      await act(async () => void vi.advanceTimersByTime(3_000))
      expect(host.textContent).toBe('')
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps the pre-capture consent banner until the user answers, however long it waits', async () => {
    vi.useFakeTimers()
    try {
      const doc = installDocument()
      const host = doc.createElement('div')
      doc.body.appendChild(host)
      root = createRoot(host as unknown as Element)
      let seen = 0
      await act(async () => {
        root?.render(
          createElement(RecordingConsentReminder, {
            listening: false,
            requested: true,
            requireIndicator: true,
            lastReminderAt: 0,
            ...handlers,
            onReminderSeen: () => {
              seen += 1
            }
          })
        )
      })
      await act(async () => {
        vi.advanceTimersByTime(10_000)
      })
      expect(host.textContent).toContain('Consent before recording')
      expect(host.query('Cancel')).toBeTruthy()
      expect(seen).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })
})
