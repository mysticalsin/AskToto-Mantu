/**
 * Settings → About → Diagnostics. Vitest runs in node, with no jsdom, so this mounts the real section on the
 * same small document stand-in the other renderer click tests use.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DiagnosticsExportResult } from '@shared/ipc'
import type { DiagnosticsPreviewResult } from '@shared/export-types'
import { SupportBundleSection } from './SupportBundleSection'

const PREVIEW_FAILED = 'Could not preview diagnostics.'
const EXPORT_FAILED = 'Could not export diagnostics.'
const PREVIEW_LABEL = 'Preview what would be exported'
const EXPORT_LABEL = 'Export diagnostics bundle'
const PREPARING = 'Preparing preview…'
const EXPORTING = 'Exporting…'

const previewOk: DiagnosticsPreviewResult = {
  ok: true,
  files: [
    {
      name: 'main.log',
      bytes: 8,
      sha256: 'ab',
      redactions: { total: 1, secret: 1, email: 0, 'home-path': 0, 'url-credential': 0, 'content-field': 0 },
      text: 'boot line',
      textTruncated: false
    }
  ],
  totalBytes: 8,
  totalRedactions: 1
}

const exportOk: DiagnosticsExportResult = {
  ok: true,
  path: 'diagnostics-fixture',
  files: 1,
  receipt: {
    exportId: 'fixture-export',
    kind: 'diagnostics-bundle',
    destination: 'diagnostics-fixture',
    bytes: 8,
    sha256: 'ab',
    writtenAt: '2026-01-01T00:00:00.000Z',
    conflictResolution: 'none'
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

  contains(node: MiniNode | null): boolean {
    let current = node
    while (current) {
      if (current === this) return true
      current = current.parentNode
    }
    return false
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, String(value))
    if (name === 'class') this.className = String(value)
    if (name === 'disabled') this.disabled = true
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name)
    if (name === 'disabled') this.disabled = false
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

class MiniDoc extends MiniNode {
  nodeType = 9
  nodeName = '#document'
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
  }

  createElement(name: string): MiniNode {
    return new MiniNode(this, name, 'http://www.w3.org/1999/xhtml')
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

function installDom(platform: string, reducedMotion: boolean): MiniDoc {
  const doc = new MiniDoc()
  const windowLike = {
    document: doc,
    HTMLElement: MiniNode,
    HTMLIFrameElement: class HTMLIFrameElement {},
    Element: MiniNode,
    Node: MiniNode,
    SVGElement: MiniNode,
    navigator: { platform, userAgent: platform === 'Win32' ? 'Windows' : 'Mac' },
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    requestAnimationFrame: (fn: () => void) => setTimeout(fn, 0),
    cancelAnimationFrame: (id: number) => clearTimeout(id),
    matchMedia: (query: string) => ({
      matches: reducedMotion && query.includes('prefers-reduced-motion'),
      media: query,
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
  doc.defaultView = windowLike
  vi.stubGlobal('document', doc)
  vi.stubGlobal('window', windowLike)
  vi.stubGlobal('HTMLElement', MiniNode)
  vi.stubGlobal('HTMLIFrameElement', windowLike.HTMLIFrameElement)
  vi.stubGlobal('Element', MiniNode)
  vi.stubGlobal('Node', MiniNode)
  vi.stubGlobal('SVGElement', MiniNode)
  vi.stubGlobal('navigator', windowLike.navigator)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  return doc
}

function buttonNamed(host: MiniNode, label: string): MiniNode {
  const found = host.querySelectorAll('button').find((node) => (node.textContent ?? '').includes(label))
  if (!found) throw new Error(`missing button ${label}`)
  return found
}

function danger(host: MiniNode): MiniNode[] {
  return host.querySelectorAll('[role="alert"]').filter((node) => node.className.includes('text-[var(--color-danger)]'))
}

function expectIdle(host: MiniNode, label: string, busy: string): void {
  expect(host.textContent ?? '').not.toContain(busy)
  const button = buttonNamed(host, label)
  expect(button.disabled).toBe(false)
  expect(button.getAttribute('aria-busy')).not.toBe('true')
}

function expectDanger(host: MiniNode, text: string): void {
  const nodes = danger(host)
  const hit = nodes.find((node) => node.textContent === text)
  expect(hit?.textContent ?? '').toBe(text)
  expect(hit?.className ?? '').toContain('text-[12px]')
  expect(hit?.className ?? '').not.toMatch(/animate|transition/)
  expect(text.trim()).not.toBe('')
}

interface Harness {
  host: MiniNode
  root: Root
}

function mount(toto: Record<string, unknown>, platform = 'MacIntel', reducedMotion = false): Harness {
  const doc = installDom(platform, reducedMotion)
  ;(window as unknown as { toto: Record<string, unknown> }).toto = toto
  const host = doc.createElement('div')
  doc.body.appendChild(host)
  const root = createRoot(host as unknown as Element)
  act(() => {
    root.render(createElement(SupportBundleSection))
  })
  return { host, root }
}

async function click(host: MiniNode, label: string): Promise<void> {
  await act(async () => {
    buttonNamed(host, label).click()
  })
}

function deferred<T>(): {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (error: unknown) => void
} {
  let resolve: (value: T) => void = () => undefined
  let reject: (error: unknown) => void = () => undefined
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

async function settle(reject: (error: unknown) => void, error: unknown, promise: Promise<unknown>): Promise<void> {
  await act(async () => {
    reject(error)
    await promise.catch(() => undefined)
  })
}

describe('SupportBundleSection diagnostics errors', () => {
  let root: Root | null = null

  afterEach(() => {
    act(() => root?.unmount())
    root = null
    vi.unstubAllGlobals()
  })

  it('a rejected preview shows a non-empty error and clears the preparing state', async () => {
    const pending = deferred<DiagnosticsPreviewResult>()
    const harness = mount({
      diagnosticsPreview: () => pending.promise,
      diagnosticsExport: () => new Promise(() => undefined)
    })
    root = harness.root
    await click(harness.host, PREVIEW_LABEL)
    expect(harness.host.textContent ?? '').toContain(PREPARING)
    expect(buttonNamed(harness.host, PREPARING).disabled).toBe(true)
    await settle(pending.reject, new Error('preview channel rejected'), pending.promise)
    expectDanger(harness.host, 'preview channel rejected')
    expectIdle(harness.host, PREVIEW_LABEL, PREPARING)
  })

  it('a rejected export shows a non-empty error and clears the exporting state', async () => {
    const pending = deferred<DiagnosticsExportResult>()
    const harness = mount({
      diagnosticsPreview: () => new Promise(() => undefined),
      diagnosticsExport: () => pending.promise
    })
    root = harness.root
    await click(harness.host, EXPORT_LABEL)
    expect(harness.host.textContent ?? '').toContain(EXPORTING)
    expect(buttonNamed(harness.host, EXPORTING).disabled).toBe(true)
    await settle(pending.reject, new Error('export channel rejected'), pending.promise)
    expectDanger(harness.host, 'export channel rejected')
    expectIdle(harness.host, EXPORT_LABEL, EXPORTING)
  })

  it.each([
    ['blank Error', new Error('   ')],
    ['empty Error', new Error('')],
    ['blank string', '   '],
    ['empty string', ''],
    ['null', null],
    ['undefined', undefined],
    ['number', 0],
    ['object', { code: 'EFAIL' }],
    ['newline', '\n\t']
  ])('a preview rejection (%s) shows the fallback and leaves the button idle', async (_label, error) => {
    const pending = deferred<DiagnosticsPreviewResult>()
    const harness = mount({ diagnosticsPreview: () => pending.promise, diagnosticsExport: vi.fn() })
    root = harness.root
    await click(harness.host, PREVIEW_LABEL)
    await settle(pending.reject, error, pending.promise)
    expectDanger(harness.host, PREVIEW_FAILED)
    expectIdle(harness.host, PREVIEW_LABEL, PREPARING)
  })

  it.each([
    ['blank Error', new Error('')],
    ['string', '   '],
    ['null', null]
  ])('an export rejection (%s) shows the fallback and leaves the button idle', async (_label, error) => {
    const pending = deferred<DiagnosticsExportResult>()
    const harness = mount({ diagnosticsExport: () => pending.promise, diagnosticsPreview: vi.fn() })
    root = harness.root
    await click(harness.host, EXPORT_LABEL)
    await settle(pending.reject, error, pending.promise)
    expectDanger(harness.host, EXPORT_FAILED)
    expectIdle(harness.host, EXPORT_LABEL, EXPORTING)
  })

  it('a string rejection is shown as that text, not the fallback', async () => {
    const harness = mount({
      diagnosticsPreview: () => Promise.reject('disk full'),
      diagnosticsExport: () => Promise.reject('folder unavailable')
    })
    root = harness.root
    await click(harness.host, PREVIEW_LABEL)
    await click(harness.host, EXPORT_LABEL)
    expectDanger(harness.host, 'disk full')
    expectDanger(harness.host, 'folder unavailable')
    expectIdle(harness.host, PREVIEW_LABEL, PREPARING)
    expectIdle(harness.host, EXPORT_LABEL, EXPORTING)
  })

  it('a synchronous throw shows the message and does not stay preparing', async () => {
    const harness = mount({
      diagnosticsPreview: () => {
        throw new Error('sync preview')
      },
      diagnosticsExport: () => {
        throw new Error('sync export')
      }
    })
    root = harness.root
    await click(harness.host, PREVIEW_LABEL)
    await click(harness.host, EXPORT_LABEL)
    expectDanger(harness.host, 'sync preview')
    expectDanger(harness.host, 'sync export')
    expectIdle(harness.host, PREVIEW_LABEL, PREPARING)
    expectIdle(harness.host, EXPORT_LABEL, EXPORTING)
  })

  it('a late rejection still clears preparing and shows the error', async () => {
    const harness = mount({
      diagnosticsPreview: () =>
        new Promise<DiagnosticsPreviewResult>((_resolve, reject) => {
          setTimeout(() => reject(new Error('preview timed out')), 20)
        }),
      diagnosticsExport: vi.fn()
    })
    root = harness.root
    await click(harness.host, PREVIEW_LABEL)
    expect(harness.host.textContent ?? '').toContain(PREPARING)
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 40))
    })
    expectDanger(harness.host, 'preview timed out')
    expectIdle(harness.host, PREVIEW_LABEL, PREPARING)
  })

  it('a throw after a successful preview replaces the file list with the error', async () => {
    let previewCalls = 0
    const harness = mount({
      diagnosticsPreview: () => {
        previewCalls += 1
        return previewCalls === 1 ? Promise.resolve(previewOk) : Promise.reject(new Error('preview channel rejected'))
      },
      diagnosticsExport: vi.fn()
    })
    root = harness.root
    await click(harness.host, PREVIEW_LABEL)
    expect(harness.host.textContent ?? '').toContain('boot line')
    expect(harness.host.textContent ?? '').toContain('1 files')
    await click(harness.host, PREVIEW_LABEL)
    expectDanger(harness.host, 'preview channel rejected')
    expect(harness.host.textContent ?? '').not.toContain('boot line')
    expectIdle(harness.host, PREVIEW_LABEL, PREPARING)
  })

  it('a throw after a successful export replaces the receipt with the error', async () => {
    let exportCalls = 0
    const harness = mount({
      diagnosticsPreview: vi.fn(),
      diagnosticsExport: () => {
        exportCalls += 1
        return exportCalls === 1 ? Promise.resolve(exportOk) : Promise.reject(new Error('export channel rejected'))
      }
    })
    root = harness.root
    await click(harness.host, EXPORT_LABEL)
    expect(harness.host.textContent ?? '').toContain('Exported to diagnostics-fixture')
    await click(harness.host, EXPORT_LABEL)
    expectDanger(harness.host, 'export channel rejected')
    expect(harness.host.textContent ?? '').not.toContain('Exported to diagnostics-fixture')
    expectIdle(harness.host, EXPORT_LABEL, EXPORTING)
  })

  it('a preview throw leaves a finished export receipt in place', async () => {
    const harness = mount({
      diagnosticsPreview: () => Promise.reject(new Error('preview channel rejected')),
      diagnosticsExport: () => Promise.resolve(exportOk)
    })
    root = harness.root
    await click(harness.host, EXPORT_LABEL)
    await click(harness.host, PREVIEW_LABEL)
    expectDanger(harness.host, 'preview channel rejected')
    expect(harness.host.textContent ?? '').toContain('Exported to diagnostics-fixture')
    expectIdle(harness.host, PREVIEW_LABEL, PREPARING)
  })

  it('a later successful preview clears the error', async () => {
    let previewCalls = 0
    const harness = mount({
      diagnosticsPreview: () => {
        previewCalls += 1
        return previewCalls === 1 ? Promise.reject(new Error('preview channel rejected')) : Promise.resolve(previewOk)
      },
      diagnosticsExport: vi.fn()
    })
    root = harness.root
    await click(harness.host, PREVIEW_LABEL)
    expectDanger(harness.host, 'preview channel rejected')
    await click(harness.host, PREVIEW_LABEL)
    expect(danger(harness.host)).toEqual([])
    expect(harness.host.textContent ?? '').toContain('boot line')
    expectIdle(harness.host, PREVIEW_LABEL, PREPARING)
  })

  it.each(['MacIntel', 'Win32'])('a rejected preview on %s uses the same danger line', async (platform) => {
    const harness = mount(
      {
        diagnosticsPreview: () => Promise.reject(new Error('preview channel rejected')),
        diagnosticsExport: vi.fn()
      },
      platform,
      platform === 'Win32'
    )
    root = harness.root
    await click(harness.host, PREVIEW_LABEL)
    expectDanger(harness.host, 'preview channel rejected')
    expectIdle(harness.host, PREVIEW_LABEL, PREPARING)
  })

  it('a returned preview failure is the same danger line, including a blank message', async () => {
    let calls = 0
    const harness = mount({
      diagnosticsPreview: () => {
        calls += 1
        if (calls === 1) return Promise.resolve({ ok: false, error: 'Sign in with your Mantu account first.' })
        return Promise.resolve({ ok: false, error: '   ' })
      },
      diagnosticsExport: () => Promise.resolve({ ok: false, error: '' })
    })
    root = harness.root
    await click(harness.host, PREVIEW_LABEL)
    expectDanger(harness.host, 'Sign in with your Mantu account first.')
    await click(harness.host, PREVIEW_LABEL)
    expectDanger(harness.host, PREVIEW_FAILED)
    await click(harness.host, EXPORT_LABEL)
    expectDanger(harness.host, EXPORT_FAILED)
    expectIdle(harness.host, PREVIEW_LABEL, PREPARING)
    expectIdle(harness.host, EXPORT_LABEL, EXPORTING)
  })

  it('a malformed preview shows the fallback instead of crashing the section', async () => {
    const cases: unknown[] = [
      null,
      undefined,
      'preview',
      {},
      { ok: true },
      { ok: true, files: [{ name: 'main.log' }], totalBytes: 4, totalRedactions: 0 },
      { ok: true, files: [], totalBytes: Number.NaN, totalRedactions: 0 },
      { ok: true, files: [], totalBytes: -1, totalRedactions: 0 },
      { ok: 'true', files: [] },
      { ok: false }
    ]
    let at = 0
    const harness = mount({
      diagnosticsPreview: () => Promise.resolve(cases[at] as DiagnosticsPreviewResult),
      diagnosticsExport: vi.fn()
    })
    root = harness.root
    for (; at < cases.length; at += 1) {
      await click(harness.host, PREVIEW_LABEL)
      expectDanger(harness.host, PREVIEW_FAILED)
      expect(harness.host.textContent ?? '').not.toContain('boot line')
      expectIdle(harness.host, PREVIEW_LABEL, PREPARING)
    }
  })

  it('a cancelled export stays quiet and a non-object export shows the fallback', async () => {
    let calls = 0
    const harness = mount({
      diagnosticsPreview: vi.fn(),
      diagnosticsExport: () => {
        calls += 1
        if (calls === 1) return Promise.resolve({ ok: false, cancelled: true, error: 'closed' })
        return Promise.resolve(null as unknown as DiagnosticsExportResult)
      }
    })
    root = harness.root
    await click(harness.host, EXPORT_LABEL)
    expect(danger(harness.host)).toEqual([])
    expect(harness.host.textContent ?? '').not.toContain('closed')
    expectIdle(harness.host, EXPORT_LABEL, EXPORTING)
    await click(harness.host, EXPORT_LABEL)
    expectDanger(harness.host, EXPORT_FAILED)
    expectIdle(harness.host, EXPORT_LABEL, EXPORTING)
  })

  it('a very long thrown message is shown in full and is not written to the console', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    const message = `preview ${'x'.repeat(400)}`
    const harness = mount({
      diagnosticsPreview: () => Promise.reject(new Error(message)),
      diagnosticsExport: vi.fn()
    })
    root = harness.root
    await click(harness.host, PREVIEW_LABEL)
    expectDanger(harness.host, message)
    expect(errorSpy).not.toHaveBeenCalled()
    expect(logSpy).not.toHaveBeenCalled()
    expectIdle(harness.host, PREVIEW_LABEL, PREPARING)
    errorSpy.mockRestore()
    logSpy.mockRestore()
  })

  it('a message that looks like markup is text, not an element', async () => {
    const message = '<script>not-run</script>'
    const harness = mount({
      diagnosticsPreview: () => Promise.reject(new Error(message)),
      diagnosticsExport: vi.fn()
    })
    root = harness.root
    await click(harness.host, PREVIEW_LABEL)
    expectDanger(harness.host, message)
    expect(danger(harness.host)[0]?.querySelectorAll('script') ?? []).toEqual([])
    expectIdle(harness.host, PREVIEW_LABEL, PREPARING)
  })

  it('preview and export can fail together and both buttons return to idle', async () => {
    const preview = deferred<DiagnosticsPreviewResult>()
    const exported = deferred<DiagnosticsExportResult>()
    const harness = mount({
      diagnosticsPreview: () => preview.promise,
      diagnosticsExport: () => exported.promise
    })
    root = harness.root
    await click(harness.host, PREVIEW_LABEL)
    await click(harness.host, EXPORT_LABEL)
    expect(harness.host.textContent ?? '').toContain(PREPARING)
    expect(harness.host.textContent ?? '').toContain(EXPORTING)
    await settle(preview.reject, new Error('preview channel rejected'), preview.promise)
    await settle(exported.reject, new Error('export channel rejected'), exported.promise)
    expectDanger(harness.host, 'preview channel rejected')
    expectDanger(harness.host, 'export channel rejected')
    expectIdle(harness.host, PREVIEW_LABEL, PREPARING)
    expectIdle(harness.host, EXPORT_LABEL, EXPORTING)
  })

  it('a returned error with surrounding spaces is trimmed', async () => {
    const harness = mount({
      diagnosticsPreview: () => Promise.resolve({ ok: false, error: '  preview unavailable  ' }),
      diagnosticsExport: () => Promise.resolve({ ok: false, error: '  export unavailable  ' })
    })
    root = harness.root
    await click(harness.host, PREVIEW_LABEL)
    await click(harness.host, EXPORT_LABEL)
    expectDanger(harness.host, 'preview unavailable')
    expectDanger(harness.host, 'export unavailable')
    expect(harness.host.textContent ?? '').not.toContain('  preview unavailable  ')
  })

  it('a non-string receipt path shows the fallback and does not render the path', async () => {
    const harness = mount({
      diagnosticsPreview: vi.fn(),
      diagnosticsExport: () =>
        Promise.resolve({
          ok: true,
          receipt: { destination: ['not-a-path'], exportId: 'fixture-export' }
        } as unknown as DiagnosticsExportResult)
    })
    root = harness.root
    await click(harness.host, EXPORT_LABEL)
    expectDanger(harness.host, EXPORT_FAILED)
    expect(harness.host.textContent ?? '').not.toContain('not-a-path')
    expectIdle(harness.host, EXPORT_LABEL, EXPORTING)
  })

  it('an empty preview list stays a preview', async () => {
    const harness = mount({
      diagnosticsPreview: () => Promise.resolve({ ok: true, files: [], totalBytes: 0, totalRedactions: 0 }),
      diagnosticsExport: vi.fn()
    })
    root = harness.root
    await click(harness.host, PREVIEW_LABEL)
    expect(harness.host.textContent ?? '').toContain('0 files, 0 bytes, 0 values redacted')
    expect(danger(harness.host)).toEqual([])
    expectIdle(harness.host, PREVIEW_LABEL, PREPARING)
  })
})
