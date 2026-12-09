import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { COACH_FIRST_OPEN_MS, type CoachEdgeView } from '@shared/coach-edge'
import {
  COACH_EDGE_CLOSE_FALLBACK_MS,
  COACH_EDGE_REDUCED_CLOSE_FALLBACK_MS
} from '@shared/coach-edge-machine'
import { LIVE_COACH_COPY } from '@shared/live-coach/copy'
import { initialCoachState } from '@shared/live-coach/engine'
import { CoachEdge } from './CoachEdge'

/** A small document so a client component can take focus without a browser. Enough for React 18. */
class MiniNode {
  nodeType = 1
  nodeName: string
  tagName: string
  childNodes: MiniNode[] = []
  parentNode: MiniNode | null = null
  ownerDocument: MiniDoc
  namespaceURI: string | null
  attributes = new Map<string, string>()
  className = ''
  text = ''
  private listeners = new Map<string, Set<(event: MiniEvent) => void>>()
  private styleMap = new Map<string, string>()
  style = {
    setProperty: (name: string, value: string): void => {
      this.styleMap.set(name, value)
    },
    getPropertyValue: (name: string): string => this.styleMap.get(name) ?? '',
    removeProperty: (name: string): string => {
      const prev = this.styleMap.get(name) ?? ''
      this.styleMap.delete(name)
      return prev
    }
  }

  constructor(doc: MiniDoc, name: string, namespace: string | null = null) {
    this.ownerDocument = doc
    this.nodeName = name.toUpperCase()
    this.tagName = this.nodeName
    this.namespaceURI = namespace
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

  get isConnected(): boolean {
    return this.ownerDocument.contains(this)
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
    if (at < 0) return child
    const doc = this.ownerDocument
    // A browser blurs a focused node while it is still in the tree, before React paints the next one.
    if (doc.activeElement === child) {
      doc.activeElement = null
      child.dispatch('focusout')
    }
    const now = this.childNodes.indexOf(child)
    if (now >= 0) this.childNodes.splice(now, 1)
    if (child.parentNode === this) child.parentNode = null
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
    const doc = this.ownerDocument
    if (!doc || doc.activeElement === this) return
    const prev = doc.activeElement
    doc.activeElement = this
    if (prev) prev.dispatch('focusout')
    if (doc.activeElement === this) this.dispatch('focusin')
  }

  blur(): void {
    if (this.ownerDocument.activeElement === this) this.ownerDocument.activeElement = null
  }

  press(key: string): void {
    this.dispatch('keydown', key)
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

  contains(node: MiniNode | null): boolean {
    let current = node
    while (current) {
      if (current === this) return true
      current = current.parentNode
    }
    return false
  }

  querySelector(selector: string): MiniNode | null {
    return this.querySelectorAll(selector)[0] ?? null
  }

  querySelectorAll(selector: string): MiniNode[] {
    const parts = selector.split(',').map((part) => part.trim())
    const out: MiniNode[] = []
    const walk = (node: MiniNode): void => {
      if (node !== this && parts.some((part) => matches(node, part))) out.push(node)
      for (const child of node.childNodes) walk(child)
    }
    walk(this)
    return out
  }
}

function matches(node: MiniNode, selector: string): boolean {
  if (selector === 'button') return node.tagName === 'BUTTON'
  if (selector === 'input' || selector === 'select' || selector === 'textarea') {
    return node.tagName === selector.toUpperCase()
  }
  if (selector === 'a[href]') return node.tagName === 'A' && node.hasAttribute('href')
  if (selector === '[tabindex]:not([tabindex="-1"])') {
    const tab = node.getAttribute('tabindex')
    return tab !== null && tab !== '-1'
  }
  return false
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
  ctrlKey = false
  altKey = false
  metaKey = false
  button = 0
  buttons = 0
  relatedTarget: MiniNode | null = null
  timeStamp = 0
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

function find(root: MiniNode, pred: (node: MiniNode) => boolean): MiniNode | null {
  if (pred(root)) return root
  for (const child of root.childNodes) {
    const hit = find(child, pred)
    if (hit) return hit
  }
  return null
}

const view = (over: Partial<CoachEdgeView> = {}): CoachEdgeView => ({
  enabled: true,
  contentProtection: true,
  listening: true,
  stopping: false,
  state: initialCoachState(),
  userPaused: false,
  consentNeeded: false,
  aiReady: true,
  harness: false,
  brief: { shown: false, loading: false, result: null },
  context: null,
  ...over
})

/** A cue the machine treats as on screen. The words are fixtures, not a meeting. */
const shownCue = (): CoachEdgeView => {
  const state = initialCoachState()
  state.arbiter = {
    ...state.arbiter,
    visible: {
      id: 'cue-hold',
      type: 'discovery',
      key: 'cue-hold',
      chip: 'Go deeper',
      say: 'Ask what changed.',
      why: 'The pain is still vague.',
      createdAtMs: 1,
      evidenceT: null,
      priority: 10
    }
  }
  return view({ state })
}

describe('coach edge keyboard', () => {
  let root: Root | null = null
  let doc: MiniDoc | null = null
  const taps: ReturnType<typeof vi.fn> = vi.fn()
  let publish: (payload: unknown) => void = () => {}
  let win: { press(key: string): void } | null = null
  let edgeHit: ReturnType<typeof vi.fn> | null = null

  afterEach(() => {
    vi.useRealTimers()
    act(() => root?.unmount())
    root = null
    doc = null
    publish = () => {}
    win = null
    edgeHit = null
    taps.mockReset()
    delete (globalThis as { document?: unknown }).document
    delete (globalThis as { window?: unknown }).window
    delete (globalThis as { HTMLElement?: unknown }).HTMLElement
    delete (globalThis as { Element?: unknown }).Element
    delete (globalThis as { Node?: unknown }).Node
    delete (globalThis as { SVGElement?: unknown }).SVGElement
    delete (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT
  })

  async function mount(reduced = false): Promise<MiniNode> {
    doc = new MiniDoc()
    const keyListeners = new Set<(event: MiniEvent) => void>()
    const windowLike = {
      document: doc,
      HTMLElement: MiniNode,
      HTMLIFrameElement: class HTMLIFrameElement {},
      Element: MiniNode,
      Node: MiniNode,
      SVGElement: MiniNode,
      getComputedStyle: () => ({ getPropertyValue: () => '' }),
      attributes: { length: 0 },
      childNodes: [] as MiniNode[],
      nodeType: 1,
      parentNode: null,
      ownerDocument: doc,
      getAttributeNames: (): string[] => [],
      requestAnimationFrame: (fn: () => void) => setTimeout(fn, 0),
      cancelAnimationFrame: (id: number) => clearTimeout(id),
      setTimeout: (...args: Parameters<typeof setTimeout>) => globalThis.setTimeout(...args),
      clearTimeout: (...args: Parameters<typeof clearTimeout>) => globalThis.clearTimeout(...args),
      ...(reduced
        ? {
            matchMedia: () => ({
              matches: true,
              addEventListener() {},
              removeEventListener() {}
            })
          }
        : {}),
      addEventListener: (type: string, fn: (event: MiniEvent) => void) => {
        if (type === 'keydown') keyListeners.add(fn)
      },
      removeEventListener: (type: string, fn: (event: MiniEvent) => void) => {
        if (type === 'keydown') keyListeners.delete(fn)
      },
      press(key: string) {
        const event = new MiniEvent('keydown', doc!.body)
        event.key = key
        for (const fn of [...keyListeners]) fn(event)
      },
      toto: {
        coachEdge: {
          onView(cb: (payload: unknown) => void) {
            publish = cb
            return () => {
              publish = () => {}
            }
          },
          open: vi.fn(),
          shut: vi.fn(),
          act: taps,
          hit: (edgeHit = vi.fn())
        }
      }
    }
    win = windowLike
    Object.assign(doc, { defaultView: windowLike })
    Object.assign(globalThis, {
      document: doc,
      window: windowLike,
      HTMLElement: MiniNode,
      Element: MiniNode,
      Node: MiniNode,
      SVGElement: MiniNode,
      IS_REACT_ACT_ENVIRONMENT: true
    })
    const host = doc.createElement('div')
    doc.body.appendChild(host)
    root = createRoot(host as unknown as Element)
    await act(async () => {
      root?.render(<CoachEdge />)
    })
    return host
  }

  it('Escape closes the panel, a consent lock stays, and keyboard open focuses the first control', async () => {
    const host = await mount()
    await act(async () => {
      publish(view())
    })
    expect(find(host, (node) => node.getAttribute('data-coach-open') === 'true')).toBeTruthy()
    const pause = find(
      host,
      (node) => node.tagName === 'BUTTON' && node.textContent.includes(LIVE_COACH_COPY.pauseControl)
    )
    expect(pause).toBeTruthy()
    await act(async () => {
      pause?.press('Escape')
    })
    expect(find(host, (node) => node.getAttribute('data-coach-open') === 'false')).toBeTruthy()
    expect(doc?.activeElement?.getAttribute('aria-label')).toBe('Show the coach')

    const tab = find(host, (node) => node.getAttribute('aria-label') === 'Show the coach')
    await act(async () => {
      tab?.press('Enter')
    })
    expect(find(host, (node) => node.getAttribute('data-coach-open') === 'true')).toBeTruthy()
    expect(doc?.activeElement?.textContent).toContain(LIVE_COACH_COPY.pauseControl)

    await act(async () => {
      doc?.activeElement?.press('Escape')
    })
    expect(doc?.activeElement?.getAttribute('aria-label')).toBe('Show the coach')
    await act(async () => {
      doc?.activeElement?.press(' ')
    })
    expect(find(host, (node) => node.getAttribute('data-coach-open') === 'true')).toBeTruthy()
    expect(doc?.activeElement?.textContent).toContain(LIVE_COACH_COPY.pauseControl)

    await act(async () => {
      doc?.activeElement?.press('Escape')
    })
    const edge = find(host, (node) => node.getAttribute('data-coach-edge') === 'right')
    await act(async () => {
      edge?.dispatch('mouseover')
    })
    expect(find(host, (node) => node.getAttribute('data-coach-open') === 'true')).toBeTruthy()
    expect(doc?.activeElement?.textContent ?? '').not.toContain(LIVE_COACH_COPY.pauseControl)

    await act(async () => {
      publish(view({ consentNeeded: true }))
    })
    expect(find(host, (node) => node.getAttribute('data-coach-open') === 'true')).toBeTruthy()
    const accept = find(host, (node) => node.tagName === 'BUTTON' && node.textContent.includes('Accept'))
    await act(async () => {
      accept?.press('Escape')
    })
    expect(find(host, (node) => node.getAttribute('data-coach-open') === 'true')).toBeTruthy()
    expect(taps).not.toHaveBeenCalledWith('consent-refuse')
    expect(taps).not.toHaveBeenCalledWith('consent-accept')
    expect(find(host, (node) => node.textContent.includes(LIVE_COACH_COPY.consent.text))).toBeTruthy()
  })

  it('a timed collapse does not move focus onto the tab', async () => {
    vi.useFakeTimers()
    const host = await mount()
    await act(async () => {
      publish(view())
    })
    expect(find(host, (node) => node.getAttribute('data-coach-open') === 'true')).toBeTruthy()
    expect(doc?.activeElement).toBeNull()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(COACH_FIRST_OPEN_MS)
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(COACH_EDGE_CLOSE_FALLBACK_MS)
    })
    expect(find(host, (node) => node.getAttribute('data-coach-open') === 'false')).toBeTruthy()
    expect(doc?.activeElement).toBeNull()
  })

  it('Escape on the shut tab does not pull focus back when a later reveal closes', async () => {
    vi.useFakeTimers()
    const host = await mount()
    await act(async () => {
      publish(view())
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(COACH_FIRST_OPEN_MS)
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(COACH_EDGE_CLOSE_FALLBACK_MS)
    })
    expect(find(host, (node) => node.getAttribute('data-coach-open') === 'false')).toBeTruthy()
    const tab = find(host, (node) => node.getAttribute('aria-label') === 'Show the coach')
    await act(async () => {
      tab?.press('Escape')
    })
    await act(async () => {
      publish(view({ consentNeeded: true }))
    })
    expect(find(host, (node) => node.getAttribute('data-coach-open') === 'true')).toBeTruthy()
    await act(async () => {
      publish(view({ consentNeeded: false }))
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(COACH_FIRST_OPEN_MS)
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(COACH_EDGE_CLOSE_FALLBACK_MS)
    })
    expect(find(host, (node) => node.getAttribute('data-coach-open') === 'false')).toBeTruthy()
    expect(doc?.activeElement?.isConnected ?? false).toBe(false)
  })

  it('keyboard open focuses the panel when it has no button, and Escape still closes it', async () => {
    const host = await mount()
    const off = { ...initialCoachState(), status: 'off' as const }
    await act(async () => {
      publish(view({ listening: true, state: off }))
    })
    const edge = find(host, (node) => node.getAttribute('data-coach-edge') === 'right')
    await act(async () => {
      edge?.dispatch('keydown', 'Escape')
    })
    expect(find(host, (node) => node.getAttribute('data-coach-open') === 'false')).toBeTruthy()
    const tab = doc?.activeElement
    expect(tab?.getAttribute('aria-label')).toBe('Show the coach')
    await act(async () => {
      tab?.press('Enter')
    })
    expect(find(host, (node) => node.getAttribute('data-coach-open') === 'true')).toBeTruthy()
    expect(doc?.activeElement?.getAttribute('data-coach-panel')).toBe('')
    await act(async () => {
      doc?.activeElement?.press('Escape')
    })
    expect(find(host, (node) => node.getAttribute('data-coach-open') === 'false')).toBeTruthy()
    expect(doc?.activeElement?.getAttribute('aria-label')).toBe('Show the coach')
  })

  it('Escape on the window closes an open panel and returns focus to the tab', async () => {
    const host = await mount()
    await act(async () => {
      publish(view())
    })
    expect(find(host, (node) => node.getAttribute('data-coach-open') === 'true')).toBeTruthy()
    expect(doc?.activeElement).toBeNull()
    await act(async () => {
      win?.press('Escape')
    })
    expect(find(host, (node) => node.getAttribute('data-coach-open') === 'false')).toBeTruthy()
    expect(doc?.activeElement?.getAttribute('aria-label')).toBe('Show the coach')
  })

  it('Escape on the window does not dismiss a consent lock', async () => {
    const host = await mount()
    await act(async () => {
      publish(view({ consentNeeded: true }))
    })
    expect(find(host, (node) => node.getAttribute('data-coach-open') === 'true')).toBeTruthy()
    await act(async () => {
      win?.press('Escape')
    })
    expect(find(host, (node) => node.getAttribute('data-coach-open') === 'true')).toBeTruthy()
    expect(taps).not.toHaveBeenCalled()
    expect(find(host, (node) => node.textContent.includes(LIVE_COACH_COPY.consent.text))).toBeTruthy()
  })

  it('Escape on a cue card skips that card and leaves the panel open', async () => {
    const host = await mount()
    const state = initialCoachState()
    state.arbiter = {
      ...state.arbiter,
      visible: {
        id: 'cue-1',
        type: 'discovery',
        key: 'cue-1',
        chip: 'Go deeper',
        say: 'Ask what changed.',
        why: 'The pain is still vague.',
        createdAtMs: 1,
        evidenceT: null,
        priority: 10
      }
    }
    await act(async () => {
      publish(view({ state }))
    })
    const card = find(host, (node) => node.hasAttribute('data-cue-card'))
    expect(card).toBeTruthy()
    await act(async () => {
      card?.press('Escape')
    })
    expect(find(host, (node) => node.getAttribute('data-coach-open') === 'true')).toBeTruthy()
    expect(taps).toHaveBeenCalledWith('not-useful')
    expect(taps).not.toHaveBeenCalledWith('consent-refuse')
  })

  it('collapses a reduced-motion reveal when the first-open time elapses, without moving focus', async () => {
    vi.useFakeTimers()
    const host = await mount(true)
    await act(async () => {
      publish(view())
    })
    expect(find(host, (node) => node.getAttribute('data-coach-open') === 'true')).toBeTruthy()
    expect(doc?.activeElement).toBeNull()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(COACH_FIRST_OPEN_MS)
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(COACH_EDGE_REDUCED_CLOSE_FALLBACK_MS)
    })
    expect(find(host, (node) => node.getAttribute('data-coach-open') === 'false')).toBeTruthy()
    expect(doc?.activeElement).toBeNull()
  })

  it('holds a keyboard-opened panel through the reveal window, then Escape closes it', async () => {
    vi.useFakeTimers()
    const host = await mount()
    await act(async () => {
      publish(view())
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(COACH_FIRST_OPEN_MS)
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(COACH_EDGE_CLOSE_FALLBACK_MS)
    })
    const tab = find(host, (node) => node.getAttribute('aria-label') === 'Show the coach')
    await act(async () => {
      tab?.press('Enter')
    })
    expect(find(host, (node) => node.getAttribute('data-coach-open') === 'true')).toBeTruthy()
    expect(doc?.activeElement?.textContent).toContain(LIVE_COACH_COPY.pauseControl)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(COACH_FIRST_OPEN_MS)
    })
    expect(find(host, (node) => node.getAttribute('data-coach-open') === 'true')).toBeTruthy()
    await act(async () => {
      doc?.activeElement?.press('Escape')
    })
    expect(find(host, (node) => node.getAttribute('data-coach-open') === 'false')).toBeTruthy()
    expect(doc?.activeElement?.getAttribute('aria-label')).toBe('Show the coach')
  })

  it('keeps the first reveal open until the close glide finishes, without moving focus', async () => {
    vi.useFakeTimers()
    const host = await mount()
    await act(async () => {
      publish(view())
    })
    expect(find(host, (node) => node.getAttribute('data-coach-open') === 'true')).toBeTruthy()
    expect(doc?.activeElement).toBeNull()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(COACH_FIRST_OPEN_MS)
    })
    expect(find(host, (node) => node.getAttribute('data-coach-open') === 'true')).toBeTruthy()
    expect(doc?.activeElement).toBeNull()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(COACH_EDGE_CLOSE_FALLBACK_MS)
    })
    expect(find(host, (node) => node.getAttribute('data-coach-open') === 'false')).toBeTruthy()
    expect(doc?.activeElement).toBeNull()
  })

  it('keeps a reduced-motion reveal open until its shorter close glide finishes', async () => {
    vi.useFakeTimers()
    const host = await mount(true)
    await act(async () => {
      publish(view())
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(COACH_FIRST_OPEN_MS)
    })
    expect(find(host, (node) => node.getAttribute('data-coach-open') === 'true')).toBeTruthy()
    expect(doc?.activeElement).toBeNull()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(COACH_EDGE_REDUCED_CLOSE_FALLBACK_MS)
    })
    expect(find(host, (node) => node.getAttribute('data-coach-open') === 'false')).toBeTruthy()
    expect(doc?.activeElement).toBeNull()
  })

  it('Escape during the close glide shuts the panel in the same turn and returns focus to the tab', async () => {
    vi.useFakeTimers()
    const host = await mount()
    await act(async () => {
      publish(view())
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(COACH_FIRST_OPEN_MS)
    })
    expect(find(host, (node) => node.getAttribute('data-coach-open') === 'true')).toBeTruthy()
    expect(doc?.activeElement).toBeNull()
    await act(async () => {
      win?.press('Escape')
    })
    expect(find(host, (node) => node.getAttribute('data-coach-open') === 'false')).toBeTruthy()
    expect(doc?.activeElement?.getAttribute('aria-label')).toBe('Show the coach')
  })

  it('closes a keyboard-opened panel after focus leaves without pulling the tab or the pointer back', async () => {
    vi.useFakeTimers()
    const host = await mount()
    const open = (): string | null =>
      find(host, (node) => node.getAttribute('data-coach-open') !== null)?.getAttribute('data-coach-open') ?? null
    const blurEdge = async (): Promise<void> => {
      const edge = find(host, (node) => node.getAttribute('data-coach-edge') === 'right')
      expect(edge).toBeTruthy()
      await act(async () => {
        edge?.dispatch('focusout')
      })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(COACH_EDGE_CLOSE_FALLBACK_MS)
      })
    }
    await act(async () => {
      publish(view())
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(COACH_FIRST_OPEN_MS)
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(COACH_EDGE_CLOSE_FALLBACK_MS)
    })
    expect(open()).toBe('false')
    for (const key of ['Enter', ' ']) {
      const tab = find(host, (node) => node.getAttribute('aria-label') === 'Show the coach')
      expect(tab).toBeTruthy()
      edgeHit?.mockClear()
      await act(async () => {
        tab?.focus()
        tab?.press(key)
      })
      expect(open()).toBe('true')
      expect(doc?.activeElement?.textContent).toContain(LIVE_COACH_COPY.pauseControl)
      expect(edgeHit).toHaveBeenCalledWith(true)
      expect(edgeHit).not.toHaveBeenCalledWith(false)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(COACH_EDGE_CLOSE_FALLBACK_MS)
      })
      expect(open()).toBe('true')
      await blurEdge()
      expect(open()).toBe('false')
      expect(doc?.activeElement?.getAttribute('aria-label')).not.toBe('Show the coach')
      expect(edgeHit).toHaveBeenCalledWith(false)
    }
    const tab = find(host, (node) => node.getAttribute('aria-label') === 'Show the coach')
    edgeHit?.mockClear()
    await act(async () => {
      tab?.focus()
      tab?.press('Enter')
    })
    edgeHit?.mockClear()
    await act(async () => {
      doc?.activeElement?.press('Escape')
    })
    expect(open()).toBe('false')
    expect(doc?.activeElement?.getAttribute('aria-label')).toBe('Show the coach')
    expect(edgeHit).toHaveBeenCalledWith(false)
    const hold = async (next: CoachEdgeView): Promise<void> => {
      await act(async () => {
        publish(next)
      })
      expect(open()).toBe('true')
      edgeHit?.mockClear()
      await blurEdge()
      expect(open()).toBe('true')
      expect(edgeHit).not.toHaveBeenCalledWith(false)
    }
    await hold(view({ consentNeeded: true }))
    await hold(shownCue())
    await hold(view({ listening: false, brief: { shown: true, loading: false, result: null } }))
  })

  it('Escape closes Coach Edge and clears active Prep tool when open', async () => {
    const host = await mount()
    await act(async () => {
      publish(view({ listening: false, openTool: 'prep', openToolSeq: 1 }))
    })
    expect(find(host, (node) => node.hasAttribute('data-coach-edge-prep-panel'))).toBeTruthy()
    await act(async () => {
      win?.press('Escape')
    })
    expect(find(host, (node) => node.getAttribute('data-coach-open') === 'false')).toBeTruthy()
    expect(taps).toHaveBeenCalledWith('prep-clear')
  })

  it('Lock keeps Coach Edge open past the first-open timer and focus-out until Escape or unlock', async () => {
    vi.useFakeTimers()
    const host = await mount()
    await act(async () => {
      publish(view({ listening: true }))
    })
    const lockBtn = find(host, (node) => node.hasAttribute('data-coach-lock'))
    expect(lockBtn).toBeTruthy()
    expect(lockBtn?.getAttribute('data-locked')).toBe('false')
    await act(async () => {
      lockBtn?.dispatch('click')
    })
    expect(find(host, (node) => node.hasAttribute('data-coach-lock'))?.getAttribute('data-locked')).toBe('true')
    const edge = find(host, (node) => node.getAttribute('data-coach-edge') === 'right')
    await act(async () => {
      edge?.dispatch('focusout')
      await vi.advanceTimersByTimeAsync(COACH_FIRST_OPEN_MS + COACH_EDGE_CLOSE_FALLBACK_MS)
    })
    expect(find(host, (node) => node.getAttribute('data-coach-open') === 'true')).toBeTruthy()
    await act(async () => {
      win?.press('Escape')
    })
    expect(find(host, (node) => node.getAttribute('data-coach-open') === 'false')).toBeTruthy()
  })
})
