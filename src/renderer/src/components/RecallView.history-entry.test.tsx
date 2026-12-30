/**
 * MF-9 / MF-61: History has one search field, one Intelligence opener, and an honest graph status.
 * Vitest runs in node. The mounted cases use the same tiny DOM the other renderer tests use.
 */
import { act, createElement, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BrainStatus } from '@shared/brain'
import { RECALL_SEARCH_MAX_CHARS } from '@shared/recall-search'
import { resetCallTypes } from './history/call-type-store'
import { GraphBar } from './history/GraphBar'
import { RecallView } from './RecallView'
import { useHistoryList } from './history/use-history-list'
import { useTransitionView } from '../lib/history-transition'
import type { RendererView } from '@shared/renderer-view'

vi.mock('thinking-orbs', () => ({
  ThinkingOrb: (props: { state: string; size: number }) =>
    createElement('canvas', {
      'data-thinking-orb': '1',
      'data-state': props.state,
      'data-size': String(props.size)
    }),
  resolvePreset: () => ({ mode: 'orbits', speed: 1, opts: {} }),
  MODE_DRAWS: { orbits: () => {} }
}))

const STRIP = 'bg-white/[0.03] px-3 py-2'
const EMPTY_LINE = 'No meetings saved yet. Finish one with Stop meeting.'

const COUNTS = {
  meetings: 17,
  people: 9,
  accounts: 4,
  deals: 0,
  nodes: 1,
  edges: 0,
  warnings: 0,
  revision: 3,
  ingestedFiles: ['notes.md']
} as BrainStatus

const MEETING = {
  file: 'notes.md',
  title: 'Notes',
  date: '2026-01-15T15:04:00.000Z',
  mode: 'general',
  durationMin: 12,
  participants: [] as string[]
}

type Gate<T> = {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (reason: unknown) => void
}

function gate<T>(): Gate<T> {
  let resolve: (value: T) => void = () => undefined
  let reject: (reason: unknown) => void = () => undefined
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function buttonLabels(html: string): string[] {
  const labels: string[] = []
  const re = /<button\b([^>]*)>([\s\S]*?)<\/button>/g
  let match: RegExpExecArray | null
  while ((match = re.exec(html))) {
    const text = match[2]
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
    const title = /title="([^"]*)"/.exec(match[1])?.[1] ?? ''
    const aria = /aria-label="([^"]*)"/.exec(match[1])?.[1] ?? ''
    if (/intelligence/i.test(`${text} ${title} ${aria}`)) labels.push(text || aria || title)
  }
  return labels
}

function historyMarkup(): string {
  return renderToStaticMarkup(
    <RecallView onOpenFolder={() => undefined} onIntelligence={() => undefined} onNewChat={() => undefined} />
  )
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

class MiniNode {
  nodeType = 1
  nodeName: string
  tagName: string
  childNodes: MiniNode[] = []
  parentNode: MiniNode | null = null
  ownerDocument: MiniDoc
  namespaceURI: string | null
  attributes = new Map<string, string>()
  text = ''
  value = ''
  disabled = false
  width = 0
  height = 0
  style: { setProperty: (name: string, value: string) => void; getPropertyValue: (name: string) => string } & Record<
    string,
    string
  >
  private listeners = new Map<string, Set<(event: MiniEvent) => void>>()

  constructor(doc: MiniDoc, name: string, namespace: string | null = null) {
    this.ownerDocument = doc
    this.nodeName = name.startsWith('#') ? name : name.toUpperCase()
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

  get className(): string {
    return this.attributes.get('class') ?? ''
  }

  set className(value: string) {
    this.attributes.set('class', value)
  }

  get firstChild(): MiniNode | null {
    return this.childNodes[0] ?? null
  }

  get nextSibling(): MiniNode | null {
    const siblings = this.parentNode?.childNodes
    if (!siblings) return null
    const at = siblings.indexOf(this)
    return at >= 0 ? (siblings[at + 1] ?? null) : null
  }

  get textContent(): string {
    if (this.nodeType === 3 || this.nodeType === 8) return this.text
    return this.childNodes.map((child) => child.textContent).join('')
  }

  set textContent(value: string) {
    this.childNodes = []
    if (value) this.appendChild(this.ownerDocument.createTextNode(value))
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

  /** Runs the document's listeners for an event of `target`, as a scroll reaches a capturing listener. */
  fire(type: string, target: MiniNode): void {
    for (const fn of this.listeners.get(type) ?? []) fn(new MiniEvent(type, target))
  }

  private top = 0

  /** As in a window: only a box that scrolls takes a position. */
  get scrollTop(): number {
    return this.top
  }

  set scrollTop(value: number) {
    if (this.className.includes('test-scroller')) this.top = value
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
}

class MiniDoc extends MiniNode {
  nodeType = 9
  nodeName = '#document'
  documentElement: MiniNode
  body: MiniNode
  activeElement: MiniNode | null = null
  visibilityState: DocumentVisibilityState = 'visible'
  defaultView: object | null = null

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
}

function matches(node: MiniNode, selector: string): boolean {
  if (node.nodeType !== 1) return false
  if (selector.startsWith('.')) return node.className.split(/\s+/).includes(selector.slice(1))
  return node.tagName === selector.toUpperCase()
}

function installDom(toto: Record<string, unknown>): MiniDoc {
  const doc = new MiniDoc()
  const view = {
    document: doc,
    toto,
    HTMLElement: MiniNode,
    HTMLIFrameElement: class HTMLIFrameElement {},
    Element: MiniNode,
    Node: MiniNode,
    SVGElement: MiniNode,
    navigator: { platform: 'MacIntel', userAgent: 'test' },
    location: { href: 'http://127.0.0.1/', search: '' },
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    matchMedia: () => ({
      matches: false,
      media: '',
      addEventListener: () => undefined,
      removeEventListener: () => undefined
    }),
    requestAnimationFrame: (fn: () => void) => setTimeout(fn, 0),
    cancelAnimationFrame: (id: number) => clearTimeout(id),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval
  }
  doc.defaultView = view
  vi.stubGlobal('document', doc)
  vi.stubGlobal('window', view)
  vi.stubGlobal('HTMLElement', MiniNode)
  vi.stubGlobal('Element', MiniNode)
  vi.stubGlobal('Node', MiniNode)
  vi.stubGlobal('SVGElement', MiniNode)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  return doc
}

function mount(doc: MiniDoc, node: ReactElement): { root: Root; host: MiniNode } {
  const host = doc.createElement('div')
  doc.body.appendChild(host)
  const root = createRoot(host as unknown as Element)
  act(() => {
    root.render(node)
  })
  return { root, host }
}

function intelligenceLabels(host: MiniNode): string[] {
  return host
    .querySelectorAll('button')
    .map((node) => node.textContent.replace(/\s+/g, ' ').trim())
    .filter((label) => /intelligence/i.test(label))
}

function markupOf(node: MiniNode): string {
  if (node.nodeType !== 1) return node.text
  const attrs = [...node.attributes.entries()].map(([key, value]) => ` ${key}="${value}"`).join('')
  return `<${node.nodeName}${attrs}>${node.childNodes.map(markupOf).join('')}</${node.nodeName}>`
}

const quietToto = {
  importJobsList: () =>
    Promise.resolve({
      jobs: [],
      heldJobIds: [],
      policyBlocked: false,
      policyHeldJobIds: [],
      inventoryOverflow: false,
      policyHoldOverflow: false
    }),
  onImportAudioProgress: () => () => undefined,
  onImportAssetsProgress: () => () => undefined,
  onSettingsChanged: () => () => undefined,
  onRecallHydration: () => () => undefined,
  getSettings: () => Promise.resolve({}),
  calendarToday: () => Promise.resolve({ ok: true, events: [] }),
  reportHistorySettled: () => Promise.resolve(),
  callTypeList: () => Promise.resolve({}),
  brainOpenDashboard: () => Promise.resolve({ ok: true }),
  brainBackfill: () => Promise.resolve({ queued: 0 })
}

describe('History search and Intelligence entry (MF-9)', () => {
  let root: Root | null = null

  afterEach(() => {
    act(() => root?.unmount())
    root = null
    vi.unstubAllGlobals()
    resetCallTypes()
  })

  it('renders one text input whose placeholder is Search meetings', () => {
    const html = historyMarkup()
    const inputs = [...html.matchAll(/<input\b[^>]*>/g)].map((match) => match[0])
    expect(inputs).toHaveLength(1)
    expect(inputs[0]).toContain('placeholder="Search meetings"')
    expect(inputs[0]).toContain('aria-label="Search past meetings"')
    expect(inputs[0]).toContain(`maxLength="${RECALL_SEARCH_MAX_CHARS}"`)
    expect(html).toContain('Import meetings')
    expect(html).not.toContain('Ask or search anything')
  })

  it('offers exactly one control that opens Intelligence', () => {
    const html = historyMarkup()
    expect(buttonLabels(html)).toEqual(['Intelligence'])
    expect(html).not.toContain('Update Intelligence')
    expect(html).not.toContain('build a brain from your meetings')
  })

  it('hides the Intelligence strip when the meeting list is empty and keeps the stop control name', async () => {
    const list = gate<unknown[]>()
    const doc = installDom({
      ...quietToto,
      recallList: () => list.promise,
      brainStatus: () => new Promise(() => undefined)
    })
    const mounted = mount(doc, <RecallView onOpenFolder={() => undefined} onIntelligence={() => undefined} />)
    root = mounted.root
    const host = mounted.host
    expect(markupOf(host)).toContain(STRIP)
    await act(async () => {
      list.resolve([])
      await list.promise
    })
    expect(host.textContent).toContain(EMPTY_LINE)
    expect(markupOf(host)).not.toContain(STRIP)
    expect(intelligenceLabels(host)).toEqual(['Intelligence'])
  })

  it('keeps the strip and one Intelligence control when a meeting is listed', async () => {
    const list = gate<unknown[]>()
    const doc = installDom({
      ...quietToto,
      recallList: () => list.promise,
      brainStatus: () => new Promise(() => undefined)
    })
    const mounted = mount(doc, <RecallView onOpenFolder={() => undefined} onIntelligence={() => undefined} />)
    root = mounted.root
    await act(async () => {
      list.resolve([MEETING])
      await list.promise
    })
    expect(mounted.host.textContent).toContain('Notes')
    expect(mounted.host.textContent).not.toContain(EMPTY_LINE)
    expect(markupOf(mounted.host)).toContain(STRIP)
    expect(intelligenceLabels(mounted.host)).toEqual(['Intelligence'])
    const inputs = mounted.host.querySelectorAll('input')
    expect(inputs).toHaveLength(1)
    expect(inputs[0].getAttribute('placeholder')).toBe('Search meetings')
  })

  it('keeps the strip and one Intelligence control when the meeting list fails', async () => {
    const list = gate<unknown[]>()
    const doc = installDom({
      ...quietToto,
      recallList: () => list.promise,
      brainStatus: () => new Promise(() => undefined)
    })
    const mounted = mount(doc, <RecallView onOpenFolder={() => undefined} onIntelligence={() => undefined} />)
    root = mounted.root
    await act(async () => {
      list.reject(new Error('offline'))
      await list.promise.catch(() => undefined)
    })
    expect(mounted.host.textContent).not.toContain(EMPTY_LINE)
    expect(mounted.host.textContent).toContain('Could not load your meetings')
    expect(markupOf(mounted.host)).toContain(STRIP)
    expect(intelligenceLabels(mounted.host)).toEqual(['Intelligence'])
  })
})

const meetingNamed = (file: string): typeof MEETING => ({ ...MEETING, file, title: file })

describe('History first page', () => {
  let root: Root | null = null

  afterEach(() => {
    act(() => root?.unmount())
    root = null
    vi.unstubAllGlobals()
    resetCallTypes()
  })

  /** recallList answers the first page (asked with a count) and the full list from two separate gates. */
  function gates() {
    const first = gate<unknown[]>()
    const full = gate<unknown[]>()
    const recallList = vi.fn((_trace?: unknown, newest?: number) => (newest ? first.promise : full.promise))
    const doc = installDom({ ...quietToto, recallList, brainStatus: () => new Promise(() => undefined) })
    return { first, full, recallList, doc }
  }

  async function answer<T>(to: Gate<T>, value: T): Promise<void> {
    await act(async () => {
      to.resolve(value)
      await to.promise
    })
  }

  /** The list's own spinner: other sections have their own waits. */
  const searching = (host: MiniNode): boolean => markupOf(host).includes('data-agent-status="searching"')

  function mountList(doc: MiniDoc) {
    const seen = {} as { list: ReturnType<typeof useHistoryList> }
    function Probe(): null {
      seen.list = useHistoryList('', { current: '' })
      return null
    }
    root = mount(doc, <Probe />).root
    return { seen, files: (): string[] => seen.list.items.map((row) => row.file) }
  }

  it('shows the newest rows while the full list is out, then every meeting', async () => {
    const { first, full, doc } = gates()
    const mounted = mount(doc, <RecallView onOpenFolder={() => undefined} />)
    root = mounted.root
    expect(searching(mounted.host)).toBe(true)
    await answer(first, [meetingNamed('newest.md')])
    expect(mounted.host.textContent).toContain('newest.md')
    expect(searching(mounted.host)).toBe(false)
    expect(mounted.host.textContent).not.toContain('Show all')
    const all = [meetingNamed('newest.md'), ...Array.from({ length: 149 }, (_, i) => meetingNamed(`old-${i}.md`))]
    await answer(full, all)
    expect(mounted.host.textContent).toContain('Show all 150 meetings')
  })

  it('never calls the list empty on the first page alone', async () => {
    const { first, full, recallList, doc } = gates()
    const mounted = mount(doc, <RecallView onOpenFolder={() => undefined} />)
    root = mounted.root
    await answer(first, [])
    expect(recallList).toHaveBeenCalledTimes(2)
    expect(mounted.host.textContent).not.toContain(EMPTY_LINE)
    expect(searching(mounted.host)).toBe(true)
    await answer(full, [])
    expect(mounted.host.textContent).toContain(EMPTY_LINE)
  })

  it('keeps the first rows and says so when the full list fails', async () => {
    const { first, full, doc } = gates()
    const mounted = mount(doc, <RecallView onOpenFolder={() => undefined} />)
    root = mounted.root
    await answer(first, [meetingNamed('newest.md')])
    await act(async () => {
      full.reject(new Error('offline'))
      await full.promise.catch(() => undefined)
    })
    expect(mounted.host.textContent).toContain('newest.md')
    expect(mounted.host.textContent).toContain('Could not load your meetings')
  })

  it('never lets a late first page replace a full list', async () => {
    const first = gate<unknown[]>()
    const full = [meetingNamed('a.md'), meetingNamed('b.md')]
    const doc = installDom({
      ...quietToto,
      recallList: (_trace?: unknown, newest?: number) => (newest ? first.promise : Promise.resolve(full))
    })
    const { seen, files } = mountList(doc)
    await act(async () => seen.list.refreshList())
    expect(files()).toEqual(['a.md', 'b.md'])
    await answer(first, [meetingNamed('a.md')])
    expect(files()).toEqual(['a.md', 'b.md'])
    expect(seen.list.partial).toBe(false)
  })

  it('keeps the whole list on screen while it is read again, and asks for no first page then', async () => {
    const { first, full, recallList, doc } = gates()
    const { seen, files } = mountList(doc)
    await answer(first, [meetingNamed('a.md')])
    await answer(full, [meetingNamed('a.md'), meetingNamed('b.md')])
    await act(async () => seen.list.retryList())
    expect(files()).toEqual(['a.md', 'b.md'])
    expect(recallList.mock.calls.map(([, newest]) => newest !== undefined)).toEqual([true, false, false])
  })

  it('lists again when the window comes back, so a meeting synced meanwhile shows up', async () => {
    const { first, full, recallList, doc } = gates()
    const onFocus: Array<() => void> = []
    Object.assign(window, {
      addEventListener: (type: string, run: () => void) => {
        if (type === 'focus') onFocus.push(run)
      }
    })
    const mounted = mount(doc, <RecallView onOpenFolder={() => undefined} />)
    root = mounted.root
    await answer(first, [])
    await answer(full, [meetingNamed('here.md')])
    recallList.mockResolvedValue([meetingNamed('here.md'), meetingNamed('synced.md')])
    const later = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_000)
    await act(async () => {
      for (const run of onFocus) run()
    })
    later.mockRestore()
    expect(mounted.host.textContent).toContain('synced.md')
  })

  it('lists the meeting that just ended when it is saved after History was opened', async () => {
    const { first, full, recallList, doc } = gates()
    const history = (activeFile?: string): ReactElement => (
      <RecallView onOpenFolder={() => undefined} activeFile={activeFile} />
    )
    const mounted = mount(doc, history())
    root = mounted.root
    await answer(first, [])
    await answer(full, [])
    expect(mounted.host.textContent).toContain(EMPTY_LINE)
    recallList.mockResolvedValue([meetingNamed('ended.md')])
    await act(async () => mounted.root.render(history('ended.md')))
    expect(mounted.host.textContent).toContain('ended.md')
    await act(async () => mounted.root.render(history('ended.md')))
    expect(recallList).toHaveBeenCalledTimes(3) // the two of the first load, and one for the save
  })

  it('keeps a delete and a rename made while the full list was out', async () => {
    const { first, full, doc } = gates()
    const { seen, files } = mountList(doc)
    await answer(first, [meetingNamed('a.md'), meetingNamed('b.md')])
    expect(seen.list.partial).toBe(true)
    act(() => {
      seen.list.edit('a.md', null)
      seen.list.edit('b.md', 'Renamed')
    })
    await answer(full, [meetingNamed('a.md'), meetingNamed('b.md'), meetingNamed('c.md')])
    expect(files()).toEqual(['b.md', 'c.md'])
    expect(seen.list.items[0].title).toBe('Renamed')
  })

  it('keeps a delete made while a first page was out over rows already shown', async () => {
    const { first, full, recallList, doc } = gates()
    const { seen, files } = mountList(doc)
    await answer(first, [meetingNamed('a.md'), meetingNamed('b.md')])
    await act(async () => {
      full.reject(new Error('offline'))
      await full.promise.catch(() => undefined)
    })
    const again = gate<unknown[]>()
    recallList.mockImplementation((_trace, newest) => (newest ? again.promise : new Promise(() => undefined)))
    await act(async () => seen.list.retryList())
    act(() => seen.list.edit('a.md', null))
    await answer(again, [meetingNamed('a.md'), meetingNamed('b.md')])
    expect(files()).toEqual(['b.md'])
  })

  /** The window comes back while the full list is still out: a second request is sent for the same rows. */
  async function refreshWhileOut() {
    const { first, full, recallList, doc } = gates()
    const { seen, files } = mountList(doc)
    await answer(first, [])
    const again = gate<unknown[]>()
    recallList.mockImplementation(() => again.promise)
    await act(async () => seen.list.refreshList())
    return { full, again, seen, files }
  }

  async function fail(to: Gate<unknown[]>): Promise<void> {
    await act(async () => {
      to.reject(new Error('offline'))
      await to.promise.catch(() => undefined)
    })
  }

  it('is not answered when the full list and the refresh sent after it both fail', async () => {
    const { full, again, seen } = await refreshWhileOut()
    await fail(full)
    await fail(again)
    expect(seen.list.phase).toBe('failed')
  })

  it('shows the full list that answers after the refresh sent later failed', async () => {
    const { full, again, seen, files } = await refreshWhileOut()
    await fail(again)
    await answer(full, [meetingNamed('a.md')])
    expect(files()).toEqual(['a.md'])
    expect(seen.list.phase).toBe('ready')
  })

  it('no longer says there are no meetings when listing an empty History again fails', async () => {
    const { first, full, recallList, doc } = gates()
    const { seen } = mountList(doc)
    await answer(first, [])
    await answer(full, [])
    expect(seen.list.phase).toBe('ready')
    const again = gate<unknown[]>()
    recallList.mockImplementation(() => again.promise)
    await act(async () => seen.list.refreshList())
    await fail(again)
    expect(seen.list.phase).toBe('failed')
  })

  /** A save lists again while a search is out. Main stops that search, which resolves with no hits. */
  async function refreshDuringSearch() {
    vi.useFakeTimers()
    const searches: Array<Gate<unknown>> = []
    const doc = installDom({
      ...quietToto,
      recallList: () => Promise.resolve([]),
      recallSearch: () => {
        const next = gate<unknown>()
        searches.push(next)
        return next.promise
      }
    })
    const seen = {} as { list: ReturnType<typeof useHistoryList> }
    function Probe(): null {
      seen.list = useHistoryList('budget', { current: 'budget' })
      return null
    }
    root = mount(doc, <Probe />).root
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250)
    })
    await act(async () => seen.list.refreshList())
    vi.useRealTimers()
    const [search, again] = searches
    await answer(search, { hits: [], total: 0 })
    return { again, seen }
  }

  it('does not take a stopped search for one that found nothing, and reports the failure after it', async () => {
    const { again, seen } = await refreshDuringSearch()
    expect(seen.list.phase).toBe('loading')
    await act(async () => {
      again.reject(new Error('offline'))
      await again.promise.catch(() => undefined)
    })
    expect(seen.list.phase).toBe('failed')
  })

  it('shows the hits of the refresh that stopped a search, as the answer to what was typed', async () => {
    const { again, seen } = await refreshDuringSearch()
    await answer(again, { hits: [meetingNamed('a.md')], total: 1 })
    expect(seen.list.items.map((row) => row.file)).toEqual(['a.md'])
    expect(seen.list.phase).toBe('ready')
    expect(seen.list.debouncedQ).toBe('budget')
  })

  it('starts a typed search within 120ms so warm searches meet the 300ms target', async () => {
    vi.useFakeTimers()
    const recallSearch = vi.fn(() => Promise.resolve({ hits: [meetingNamed('a.md')], total: 1 }))
    const doc = installDom({
      ...quietToto,
      recallList: () => Promise.resolve([]),
      recallSearch
    })
    const seen = {} as { list: ReturnType<typeof useHistoryList> }
    function Probe(): null {
      seen.list = useHistoryList('rareword', { current: 'rareword' })
      return null
    }
    root = mount(doc, <Probe />).root
    await act(async () => {
      await vi.advanceTimersByTimeAsync(120)
    })
    vi.useRealTimers()
    expect(recallSearch).toHaveBeenCalledWith('rareword')
    expect(seen.list.items.map((row) => row.file)).toEqual(['a.md'])
  })
})

describe('History graph status poll (MF-61)', () => {
  let root: Root | null = null

  afterEach(() => {
    act(() => root?.unmount())
    root = null
    vi.useRealTimers()
    vi.unstubAllGlobals()
    resetCallTypes()
  })

  async function mountBar(reads: Gate<BrainStatus | null>[]): Promise<MiniNode> {
    vi.useFakeTimers()
    const doc = installDom({
      ...quietToto,
      brainStatus: () => {
        const next = gate<BrainStatus | null>()
        reads.push(next)
        return next.promise
      }
    })
    const mounted = mount(doc, createElement(GraphBar))
    root = mounted.root
    await act(async () => {
      await Promise.resolve()
    })
    return mounted.host
  }

  it('a rejected status poll renders Status unavailable and not the previous counts', async () => {
    const reads: Gate<BrainStatus | null>[] = []
    const host = await mountBar(reads)
    expect(reads.length).toBeGreaterThan(0)
    await act(async () => {
      reads[0].resolve(COUNTS)
      await reads[0].promise
    })
    expect(host.textContent).toContain('17 meetings')
    expect(host.textContent).toContain('9 people')
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000)
    })
    const failed = reads[reads.length - 1]
    await act(async () => {
      failed.reject(new Error('status down'))
      await failed.promise.catch(() => undefined)
    })
    expect(host.textContent).toContain('Status unavailable')
    expect(host.textContent).not.toContain('17 meetings')
    expect(host.textContent).not.toContain('9 people')
  })

  it('a resolved empty status is unavailable and drops the counts it replaced', async () => {
    const reads: Gate<BrainStatus | null>[] = []
    const host = await mountBar(reads)
    await act(async () => {
      reads[0].resolve(COUNTS)
      await reads[0].promise
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000)
    })
    const next = reads[reads.length - 1]
    await act(async () => {
      next.resolve(null)
      await next.promise
    })
    expect(host.textContent).toContain('Status unavailable')
    expect(host.textContent).not.toContain('17 meetings')
  })

  it('a stale failure does not hide counts from a newer successful poll', async () => {
    const reads: Gate<BrainStatus | null>[] = []
    const host = await mountBar(reads)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000)
    })
    const older = reads[0]
    const newer = reads[reads.length - 1]
    await act(async () => {
      newer.resolve(COUNTS)
      await newer.promise
    })
    await act(async () => {
      older.reject(new Error('late'))
      await older.promise.catch(() => undefined)
    })
    expect(host.textContent).toContain('17 meetings')
    expect(host.textContent).not.toContain('Status unavailable')
  })

  it('a stale success does not restore counts after a newer poll failed', async () => {
    const reads: Gate<BrainStatus | null>[] = []
    const host = await mountBar(reads)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000)
    })
    const older = reads[0]
    const newer = reads[reads.length - 1]
    await act(async () => {
      newer.reject(new Error('down'))
      await newer.promise.catch(() => undefined)
    })
    await act(async () => {
      older.resolve(COUNTS)
      await older.promise
    })
    expect(host.textContent).toContain('Status unavailable')
    expect(host.textContent).not.toContain('17 meetings')
  })

  it('an indexed-empty brain is not a failed poll and not the old promo', async () => {
    const reads: Gate<BrainStatus | null>[] = []
    const host = await mountBar(reads)
    await act(async () => {
      reads[0].resolve({ ...COUNTS, meetings: 0, people: 0, accounts: 0 })
      await reads[0].promise
    })
    expect(host.textContent).not.toContain('Status unavailable')
    expect(host.textContent).not.toContain('build a brain from your meetings')
    expect(host.textContent).not.toContain('17 meetings')
  })

  it('a first poll rejection renders Status unavailable before any counts', async () => {
    const reads: Gate<BrainStatus | null>[] = []
    const host = await mountBar(reads)
    await act(async () => {
      reads[0].reject(new Error('status down'))
      await reads[0].promise.catch(() => undefined)
    })
    expect(host.textContent).toContain('Status unavailable')
    expect(host.textContent).not.toContain('meeting')
  })

  it('a negative count is unavailable instead of painting the bad number', async () => {
    const reads: Gate<BrainStatus | null>[] = []
    const host = await mountBar(reads)
    await act(async () => {
      reads[0].resolve({ ...COUNTS, people: -2 })
      await reads[0].promise
    })
    expect(host.textContent).toContain('Status unavailable')
    expect(host.textContent).not.toContain('-2')
    expect(host.textContent).not.toContain('17 meetings')
  })

  it('a rejected poll clears an in-progress update instead of keeping its text', async () => {
    const reads: Gate<BrainStatus | null>[] = []
    const host = await mountBar(reads)
    await act(async () => {
      reads[0].resolve({ ...COUNTS, live: { pending: 2, running: true } })
      await reads[0].promise
    })
    expect(host.textContent).toContain('Updating Intelligence from 2 new meetings')
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000)
    })
    const failed = reads[reads.length - 1]
    expect(reads.length).toBeGreaterThan(1)
    await act(async () => {
      failed.reject(new Error('status down'))
      await failed.promise.catch(() => undefined)
    })
    expect(host.textContent).toContain('Status unavailable')
    expect(host.textContent).not.toContain('2 new meetings')
    expect(host.textContent).not.toContain('17 meetings')
  })

  it('a later successful poll shows the counts again after status was unavailable', async () => {
    const reads: Gate<BrainStatus | null>[] = []
    const host = await mountBar(reads)
    await act(async () => {
      reads[0].resolve(COUNTS)
      await reads[0].promise
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000)
    })
    const failed = reads[reads.length - 1]
    await act(async () => {
      failed.reject(new Error('status down'))
      await failed.promise.catch(() => undefined)
    })
    expect(host.textContent).toContain('Status unavailable')
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000)
    })
    const again = reads[reads.length - 1]
    await act(async () => {
      again.resolve({ ...COUNTS, meetings: 18, people: 3 })
      await again.promise
    })
    expect(host.textContent).toContain('18 meetings')
    expect(host.textContent).toContain('3 people')
    expect(host.textContent).not.toContain('Status unavailable')
  })

  it('a malformed status is unavailable instead of painting the bad counts', async () => {
    const reads: Gate<BrainStatus | null>[] = []
    const host = await mountBar(reads)
    await act(async () => {
      reads[0].resolve({ meetings: 'bad' } as unknown as BrainStatus)
      await reads[0].promise
    })
    expect(host.textContent).toContain('Status unavailable')
    expect(host.textContent).not.toContain('bad')
  })
})

describe('the place in the History list', () => {
  let root: Root | null = null

  afterEach(() => {
    act(() => root?.unmount())
    root = null
    vi.unstubAllGlobals()
    resetCallTypes()
  })

  const all = Array.from({ length: 130 }, (_, i) => meetingNamed(`m-${i}.md`))

  /** History and the other views, switched by the hook App uses. */
  async function app(): Promise<{ host: MiniNode; go: (view: RendererView) => Promise<void> }> {
    const doc = installDom({
      ...quietToto,
      recallList: () => Promise.resolve(all),
      recallSearch: () => Promise.resolve({ hits: all.slice(0, 3), total: 3 }),
      callTypeList: () => Promise.resolve({ 'm-1.md': { needsClassification: true } }),
      brainStatus: () => new Promise(() => undefined),
      reportHistoryTransition: () => Promise.resolve()
    })
    let setView: (view: RendererView) => void = () => undefined
    function Shell(): ReactElement {
      const [view, set] = useTransitionView(() => 'history')
      setView = set
      // App's panel is what scrolls, around the list, and it stays while the view changes inside it.
      return view === 'history' ? (
        <div className="test-scroller">
          <RecallView onOpenFolder={() => undefined} />
        </div>
      ) : (
        <p>elsewhere</p>
      )
    }
    const mounted = mount(doc, <Shell />)
    root = mounted.root
    const go = async (view: RendererView): Promise<void> => {
      await act(async () => {
        setView(view)
      })
    }
    await act(async () => undefined)
    return { host: mounted.host, go }
  }

  const panel = (host: MiniNode): MiniNode =>
    host.querySelectorAll('div').find((node) => node.className.includes('test-scroller'))!

  const scrollTo = (host: MiniNode, top: number): void => {
    panel(host).scrollTop = top
    ;(document as unknown as MiniDoc).fire('scroll', panel(host))
  }

  const showAll = async (host: MiniNode): Promise<void> => {
    const button = host.querySelectorAll('button').find((node) => node.textContent.includes('Show all'))!
    const key = Object.keys(button).find((name) => name.startsWith('__reactProps'))!
    await act(async () => {
      ;(button as unknown as Record<string, { onClick: () => void }>)[key].onClick()
    })
  }

  it('is the same after Back from a meeting, with every row still shown', async () => {
    const { host, go } = await app()
    await showAll(host)
    scrollTo(host, 4200)
    await go('review')
    await go('history')
    expect(host.textContent).toContain('m-129.md')
    expect(panel(host).scrollTop).toBe(4200)
  })

  it('is not kept for History opened again from elsewhere', async () => {
    const { host, go } = await app()
    await showAll(host)
    scrollTo(host, 4200)
    await go('review')
    await go('answer')
    await go('history')
    expect(host.textContent).toContain('Show all 130 meetings')
    expect(panel(host).scrollTop).toBe(0)
  })

  /** What React holds for a node: what a person's typing or press reaches. */
  const reactProps = <T,>(node: MiniNode): T =>
    (node as unknown as Record<string, T>)[Object.keys(node).find((name) => name.startsWith('__reactProps'))!]

  type Box = { 'aria-label'?: string; value: string; onChange: (event: { target: { value: string } }) => void }
  const searchBox = (host: MiniNode): Box =>
    host
      .querySelectorAll('input')
      .map((node) => reactProps<Box>(node))
      .find((props) => props['aria-label'] === 'Search past meetings')!

  type Toggle = { 'aria-pressed'?: boolean; onClick: () => void }
  const callTypeToggle = (host: MiniNode): Toggle =>
    reactProps<Toggle>(host.querySelectorAll('button').find((node) => node.textContent.includes('Needs a call type'))!)

  const searchAndFilter = async (host: MiniNode): Promise<void> => {
    await act(async () => searchBox(host).onChange({ target: { value: 'budget' } }))
    await act(async () => callTypeToggle(host).onClick())
  }

  it('keeps the search text and the call type filter for Back from a meeting', async () => {
    const { host, go } = await app()
    await searchAndFilter(host)
    await go('review')
    await go('history')
    expect(searchBox(host).value).toBe('budget')
    expect(callTypeToggle(host)['aria-pressed']).toBe(true)
  })

  it('starts History empty and unfiltered when it was left another way', async () => {
    const { host, go } = await app()
    await searchAndFilter(host)
    await go('answer')
    await go('history')
    expect(searchBox(host).value).toBe('')
    expect(callTypeToggle(host)['aria-pressed']).toBe(false)
  })
})
