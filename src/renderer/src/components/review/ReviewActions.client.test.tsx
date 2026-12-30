/**
 * Client checks for the Review action row: focus rings, a quiet streaming recap, the export menu,
 * and CRM copy. Vitest runs in node, so this drives the real Review with a tiny DOM.
 */
import { act, createElement, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { McpConnection, TranscriptLine } from '@shared/ipc'
import type { AnswerState } from '../../lib/ask-types'
import { NavigationGuardService } from '../../lib/navigation-guard'
import { markCrmPushed } from '../../lib/review-push-memory'
import { Review } from '../Review'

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

const NOTHING = 'Nothing was transcribed, so there is nothing to generate or save.'
const SPEECH: TranscriptLine = { speaker: 'you', text: 'The pilot starts Friday.', t: 1_735_689_600_000 }
const BLANK: TranscriptLine = { speaker: 'them', text: '   \n\t', t: 1_735_689_600_000 }
const PROVISIONAL: TranscriptLine = {
  speaker: 'you',
  text: 'The pilot starts Friday.',
  t: 1_735_689_600_000,
  provisional: true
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
  button = 0
  buttons = 1
  shiftKey = false
  altKey = false
  ctrlKey = false
  metaKey = false
  detail = 1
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

class MiniNode {
  nodeType = 1
  nodeName: string
  tagName: string
  childNodes: MiniNode[] = []
  parentNode: MiniNode | null = null
  ownerDocument: MiniDoc
  namespaceURI: string | null
  style: { setProperty: (name: string, value: string) => void } & Record<string, string>
  attributes = new Map<string, string>()
  className = ''
  classList = { length: 0, add: () => undefined, remove: () => undefined, contains: () => false }
  text = ''
  width = 0
  height = 0
  private listeners = new Map<string, Set<(event: MiniEvent) => void>>()

  constructor(doc: MiniDoc, name: string, namespace: string | null = null) {
    this.ownerDocument = doc
    this.nodeName = name.toUpperCase()
    this.tagName = this.nodeName
    this.namespaceURI = namespace
    const style: MiniNode['style'] = {
      setProperty: (name, value) => {
        style[name] = value
      }
    }
    this.style = style
  }

  setSelectionRange(): void {} // an edit box places its caret when it opens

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

  setAttributeNS(_namespace: string | null, name: string, value: string): void {
    this.setAttribute(name, value)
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

  blur(): void {}

  scrollIntoView(): void {}

  getContext(): { setTransform: () => void; clearRect: () => void } {
    return { setTransform() {}, clearRect() {} }
  }

  set title(value: string) {
    this.setAttribute('title', value)
  }

  get title(): string {
    return this.getAttribute('title') ?? ''
  }

  click(): void {
    if (this.disabled) return
    this.dispatch('click')
  }

  /** SELECT needs a live option list. React reads `node.options.length` after mount. */
  get options(): MiniNode[] {
    if (this.nodeName !== 'SELECT') return []
    const found: MiniNode[] = []
    const walk = (node: MiniNode): void => {
      for (const child of node.childNodes) {
        if (child.nodeName === 'OPTION') found.push(child)
        else walk(child)
      }
    }
    walk(this)
    return found
  }

  dispatch(type: string, init?: { key?: string }): void {
    const event = new MiniEvent(type, this)
    if (init?.key) event.key = init.key
    let node: MiniNode | null = this
    while (node) {
      event.currentTarget = node
      for (const fn of [...(node.listeners.get(type) ?? [])]) fn(event)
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

  querySelector(selector: string): MiniNode | null {
    for (const child of this.childNodes) {
      if (selectorMatches(child, selector)) return child
      const nested = child.querySelector(selector)
      if (nested) return nested
    }
    return null
  }
}

class MiniDoc extends MiniNode {
  nodeType = 9
  documentElement: MiniNode
  body: MiniNode
  activeElement: MiniNode | null = null
  hidden = false
  visibilityState = 'visible'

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

function selectorMatches(node: MiniNode, selector: string): boolean {
  if (node.nodeType !== 1) return false
  const attr = /^\[([^\]=]+)(?:="([^"]*)")?\]$/.exec(selector)
  if (attr) {
    if (attr[2] === undefined) return node.hasAttribute(attr[1] ?? '')
    return node.getAttribute(attr[1] ?? '') === attr[2]
  }
  return node.nodeName === selector.toUpperCase()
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
    setTimeout: (...args: Parameters<typeof setTimeout>) => setTimeout(...args),
    clearTimeout: (...args: Parameters<typeof clearTimeout>) => clearTimeout(...args),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    toto: {
      recallList: () => Promise.resolve([]),
      getSettings: () => Promise.resolve({ microsoftAuth: 'skipped' }),
      outlookWriteStatus: () => Promise.resolve({ signedIn: false, canDraft: false }),
      timeSavedRecord: () => Promise.resolve(undefined),
      recallSetConfidential: () => Promise.resolve({ ok: true, flagSaved: true }),
      meetingAudio: { status: () => Promise.resolve({ state: 'none' }) },
      recallRead: () => Promise.resolve(savedMeeting),
      liveCoach: { contextLink },
      brainStatus: () => Promise.resolve(null),
      brainMeetingExtraction: () => Promise.resolve(null),
      brainRead: () => Promise.resolve(null),
      openMailDraft: (email: { subject: string; body: string }) => openMailDraft(email)
    }
  }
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
  return doc
}

function buttons(node: MiniNode): MiniNode[] {
  const found: MiniNode[] = []
  const walk = (current: MiniNode): void => {
    if (current.nodeName === 'BUTTON') found.push(current)
    for (const child of current.childNodes) walk(child)
  }
  walk(node)
  return found
}

function buttonText(node: MiniNode): string {
  return node.textContent.replace(/\s+/g, ' ').trim()
}

function enabledNamed(node: MiniNode, label: string): MiniNode | undefined {
  return buttons(node).find((button) => buttonText(button) === label && !button.disabled)
}

/** The Export menu entry (role menuitem), which shares its label with the visible row button. */
function menuItem(node: MiniNode, label: string): MiniNode | undefined {
  return buttons(node).find((button) => buttonText(button) === label && button.getAttribute('role') === 'menuitem')
}

/** The visible Email recap button in the action row, never the menu entry. */
function rowEmailButton(node: MiniNode): MiniNode | undefined {
  return buttons(node).find(
    (button) => buttonText(button) === 'Email recap' && button.getAttribute('role') !== 'menuitem'
  )
}

function hasAttr(node: MiniNode, name: string, value?: string): boolean {
  if (node.nodeType === 1 && node.hasAttribute(name) && (value === undefined || node.getAttribute(name) === value)) {
    return true
  }
  return node.childNodes.some((child) => hasAttr(child, name, value))
}

const answer = (text: string, streaming = false, error: string | null = null): AnswerState => ({
  id: 'answer-1',
  text,
  streaming,
  error,
  prompt: ''
})

let root: Root | null = null

const openMailDraft =
  vi.fn<
    (email: { subject: string; body: string }) => Promise<{ via: 'outlook' | 'mail'; opened: boolean; copied: boolean }>
  >()

/** What `recallRead` answers: the saved meeting's file. */
let savedMeeting: { ok: boolean; lines: TranscriptLine[]; title?: string; startedAt?: number }
const contextLink = vi.fn(async (_request: { file: string; title: string | null }) => ({ ok: true }))

beforeEach(() => {
  savedMeeting = { ok: true, lines: [] }
  contextLink.mockClear()
  openMailDraft.mockReset()
  openMailDraft.mockResolvedValue({ via: 'mail', opened: true, copied: false })
})

afterEach(() => {
  act(() => {
    root?.unmount()
  })
  root = null
})

async function mount(node: ReactElement): Promise<MiniNode> {
  const doc = installDocument()
  const host = doc.createElement('div')
  doc.body.appendChild(host)
  root = createRoot(host as unknown as Element)
  await act(async () => {
    root?.render(node)
  })
  return host
}

function review(props: {
  lines?: TranscriptLine[]
  savedPath?: string | null
  onSave?: () => void | Promise<unknown>
  onDiscard?: () => void
  onGenerateFollowup?: () => void
  followupDraft?: AnswerState | null
  recap?: AnswerState | null
  coldCall?: {
    coaching: AnswerState | null
    onRetryCoaching?: () => void | Promise<unknown>
    booking: AnswerState | null
    onBookMeetings: () => void
  }
  isPastMeeting?: boolean
  mcpConnections?: McpConnection[]
  onDone?: () => void
  meetingMeta?: { title: string; date: string }
  confidential?: boolean
}): ReactElement {
  return (
    <Review
      recap={props.recap === undefined ? null : props.recap}
      lines={props.lines ?? []}
      savedPath={props.savedPath ?? null}
      saveError={null}
      onOpenFolder={() => undefined}
      navigationGuard={new NavigationGuardService()}
      onSave={props.onSave}
      onDiscard={props.onDiscard}
      onDone={props.onDone}
      onGenerateFollowup={props.onGenerateFollowup}
      followupDraft={props.followupDraft}
      coldCall={props.coldCall}
      isPastMeeting={props.isPastMeeting}
      mcpConnections={props.mcpConnections}
      confidential={props.confidential}
      meetingMeta={props.meetingMeta ?? (props.isPastMeeting ? { title: 'Older note', date: '2026-01-02' } : undefined)}
    />
  )
}

function walk(node: MiniNode, visit: (current: MiniNode) => void): void {
  visit(node)
  for (const child of node.childNodes) walk(child, visit)
}

function summarySection(host: MiniNode): MiniNode | undefined {
  let found: MiniNode | undefined
  walk(host, (node) => {
    if (node.nodeName === 'SECTION' && node.textContent.includes('Summary')) found = node
  })
  return found
}

function textareas(host: MiniNode): MiniNode[] {
  const found: MiniNode[] = []
  walk(host, (node) => {
    if (node.nodeName === 'TEXTAREA') found.push(node)
  })
  return found
}

/** True when the node or an ancestor is hidden. React sets the `hidden` property, not only the attribute. */
function insideHidden(node: MiniNode | undefined): boolean {
  let current: MiniNode | null | undefined = node
  while (current) {
    const flag = (current as MiniNode & { hidden?: boolean }).hidden
    if (current.hasAttribute('hidden') || flag === true) return true
    current = current.parentNode
  }
  return false
}

function countAttr(host: MiniNode, name: string): number {
  let count = 0
  walk(host, (node) => {
    if (node.nodeType === 1 && node.hasAttribute(name)) count += 1
  })
  return count
}

function nodeWithAttr(host: MiniNode, name: string): MiniNode | undefined {
  let found: MiniNode | undefined
  walk(host, (node) => {
    if (node.nodeType === 1 && node.hasAttribute(name)) found = node
  })
  return found
}

async function rerender(node: ReactElement): Promise<void> {
  await act(async () => {
    root?.render(node)
  })
}

const HARBOR: McpConnection = {
  id: 'bidstack',
  kind: 'bidstack',
  label: 'Harbor Desk',
  endpointUrl: 'https://example.invalid/mcp',
  connected: true,
  tools: [],
  extraHeaders: {}
}

describe('Review notes focus and quiet streaming', () => {
  it('shows the focus-ring class on each notes field a tab can reach', async () => {
    const host = await mount(
      review({
        isPastMeeting: true,
        lines: [SPEECH],
        recap: answer('Notes to edit.'),
        followupDraft: answer('Hello team,'),
        onGenerateFollowup: () => undefined
      })
    )
    const follow = textareas(host).find((field) => field.getAttribute('aria-label') === 'Follow-up notes')
    expect(follow?.className ?? '').toContain('focus-ring')
    expect(follow?.className ?? '').not.toContain('outline-none')
    follow?.focus()
    expect(follow?.ownerDocument.activeElement).toBe(follow)
    await act(async () => {
      enabledNamed(host, 'Edit')?.click()
    })
    const notes = textareas(host).find((field) => field.getAttribute('aria-label') === 'Edit meeting notes')
    expect(notes?.className ?? '').toContain('focus-ring')
    expect(notes?.className ?? '').not.toContain('outline-none')
    notes?.focus()
    expect(notes?.ownerDocument.activeElement).toBe(notes)
    expect(host.textContent).not.toContain('Esc to cancel')
  })

  it('keeps the summary silent while streaming and announces the finished recap once', async () => {
    const partial = answer('Partial sentence so far', true)
    const host = await mount(review({ lines: [SPEECH], recap: partial }))
    expect(summarySection(host)?.getAttribute('aria-live') ?? null).toBeNull()
    expect(countAttr(host, 'data-recap-announcement')).toBe(0)
    const longer = answer('Partial sentence so far, still writing', true)
    await rerender(review({ lines: [SPEECH], recap: longer }))
    expect(summarySection(host)?.getAttribute('aria-live') ?? null).toBeNull()
    expect(countAttr(host, 'data-recap-announcement')).toBe(0)
    const done = answer('The pilot starts Friday.')
    await rerender(review({ lines: [SPEECH], recap: done }))
    expect(countAttr(host, 'data-recap-announcement')).toBe(1)
    expect(nodeWithAttr(host, 'data-recap-announcement')?.textContent).toBe('The pilot starts Friday.')
    expect(nodeWithAttr(host, 'data-recap-announcement')?.getAttribute('aria-live')).toBe('polite')
    await rerender(review({ lines: [SPEECH], recap: done }))
    expect(countAttr(host, 'data-recap-announcement')).toBe(1)
    expect(nodeWithAttr(host, 'data-recap-announcement')?.textContent).toBe('The pilot starts Friday.')
    const edited = answer('The pilot starts Monday.')
    await rerender(review({ lines: [SPEECH], recap: edited }))
    expect(countAttr(host, 'data-recap-announcement')).toBe(0)
    await rerender(review({ lines: [SPEECH], recap: answer('The pilot starts Monday.', true) }))
    expect(countAttr(host, 'data-recap-announcement')).toBe(0)
    await rerender(review({ lines: [SPEECH], recap: edited }))
    expect(countAttr(host, 'data-recap-announcement')).toBe(1)
    expect(nodeWithAttr(host, 'data-recap-announcement')?.textContent).toBe('The pilot starts Monday.')
    await rerender(review({ lines: [SPEECH], recap: edited }))
    expect(countAttr(host, 'data-recap-announcement')).toBe(1)
  })

  it('005-US1-AS3: the Email recap menu item opens the same email and closes the menu', async () => {
    const onGenerateFollowup = vi.fn()
    const host = await mount(
      review({
        lines: [SPEECH],
        recap: answer('Ship the pilot on Friday.'),
        onGenerateFollowup,
        isPastMeeting: true
      })
    )
    expect(insideHidden(menuItem(host, 'Email recap'))).toBe(true)
    await act(async () => {
      enabledNamed(host, 'Export')?.click()
    })
    expect(insideHidden(menuItem(host, 'Email recap'))).toBe(false)
    await act(async () => {
      menuItem(host, 'Email recap')?.click()
    })
    expect(openMailDraft).toHaveBeenCalledTimes(1)
    expect(openMailDraft.mock.calls[0][0].subject).toBe('Recap: Older note (2026-01-02)')
    expect(openMailDraft.mock.calls[0][0].body).toContain('Ship the pilot on Friday.')
    expect(onGenerateFollowup).not.toHaveBeenCalled()
    expect(insideHidden(menuItem(host, 'Email recap'))).toBe(true)
    expect(host.textContent).toContain('Opened in your mail app.')
  })

  it('005-FR-001: the visible Email recap button sits right after Save, outside the menu', async () => {
    const host = await mount(
      review({ lines: [SPEECH], recap: answer('Ship the pilot on Friday.'), onSave: () => undefined })
    )
    const row = nodeWithAttr(host, 'data-review-actions')
    const labels = buttons(row ?? host)
      .filter((button) => button.getAttribute('role') !== 'menuitem')
      .map(buttonText)
    expect(labels.indexOf('Email recap')).toBe(labels.indexOf('Save') + 1)
    expect(labels.indexOf('Save')).toBeGreaterThan(-1)
  })

  it('005-US1-AS2: the Email recap button is disabled while the summary streams or is empty', async () => {
    const streaming = await mount(review({ lines: [SPEECH], recap: answer('Partial', true) }))
    expect(rowEmailButton(streaming)?.disabled).toBe(true)
    const empty = await mount(review({ lines: [SPEECH], recap: answer('  ') }))
    expect(rowEmailButton(empty)?.disabled).toBe(true)
    const ready = await mount(review({ lines: [SPEECH], recap: answer('Done.') }))
    expect(rowEmailButton(ready)?.disabled).toBe(false)
  })

  it('005-US1-AS2: the Email recap button and menu are hidden while the summary is being edited', async () => {
    const host = await mount(review({ isPastMeeting: true, lines: [SPEECH], recap: answer('Notes to edit.') }))
    expect(rowEmailButton(host)).toBeDefined()
    await act(async () => {
      enabledNamed(host, 'Edit')?.click()
    })
    expect(rowEmailButton(host)).toBeUndefined()
    expect(menuItem(host, 'Email recap')).toBeUndefined()
  })

  it('closes the export menu on Escape and on a click outside it', async () => {
    const host = await mount(review({ lines: [SPEECH], recap: answer('Ship the pilot on Friday.') }))
    await act(async () => {
      enabledNamed(host, 'Export')?.click()
    })
    expect(insideHidden(enabledNamed(host, 'Export JSON'))).toBe(false)
    await act(async () => {
      host.ownerDocument.dispatch('keydown', { key: 'Escape' })
    })
    expect(insideHidden(enabledNamed(host, 'Export JSON'))).toBe(true)
    await act(async () => {
      enabledNamed(host, 'Export')?.click()
    })
    expect(insideHidden(enabledNamed(host, 'Export PDF'))).toBe(false)
    await act(async () => {
      host.ownerDocument.dispatch('mousedown')
    })
    expect(insideHidden(enabledNamed(host, 'Export PDF'))).toBe(true)
  })

  it('still announces a summary error, including one that ends a stream', async () => {
    const host = await mount(review({ lines: [SPEECH], recap: answer('Partial sentence', true) }))
    const error = 'The summary stopped before it finished.'
    await rerender(review({ lines: [SPEECH], recap: answer('Partial sentence', false, error) }))
    const summary = summarySection(host)
    expect(summary?.getAttribute('aria-live') ?? null).toBeNull()
    expect(hasAttr(summary ?? host, 'role', 'alert')).toBe(true)
    expect(summary?.textContent).toContain(error)
    expect(countAttr(host, 'data-recap-announcement')).toBe(0)
  })
})

describe('Review CRM copy uses the connector label', () => {
  const meta = { title: 'Pilot note', date: '2026-04-02T15:00:00.000Z' }
  const summary = 'Ship the pilot on Friday.'

  it('hides CRM push when disconnected, supports Odoo MCP when connected, and names the connector on pushed/tools states', async () => {
    const disconnected = await mount(
      review({
        lines: [SPEECH],
        recap: answer(summary),
        meetingMeta: meta,
        mcpConnections: [{ ...HARBOR, connected: false }]
      })
    )
    expect(disconnected.textContent).not.toContain('Push to CRM')
    expect(disconnected.textContent).not.toContain('Connect Harbor Desk')
    expect(disconnected.textContent).not.toContain('Polo Pre-Sales')

    const odooConnected = await mount(
      review({
        lines: [SPEECH],
        recap: answer('Odoo summary payload for MCP push.'),
        meetingMeta: meta,
        mcpConnections: [
          {
            id: 'odoo',
            kind: 'odoo',
            label: 'Odoo',
            endpointUrl: 'https://odoo.example.test/mcp',
            connected: true,
            tools: ['odoo_log_meeting_note'],
            extraHeaders: {}
          }
        ]
      })
    )
    expect(odooConnected.textContent).toContain('Push to Odoo')
    await act(async () => {
      enabledNamed(odooConnected, 'Push to Odoo')?.click()
    })
    expect(odooConnected.textContent).toContain('Odoo tool')
    expect(odooConnected.textContent).toContain('odoo_log_meeting_note')

    markCrmPushed({ summary })
    const pushed = await mount(
      review({
        lines: [SPEECH],
        recap: answer(summary),
        meetingMeta: meta,
        mcpConnections: [{ ...HARBOR, tools: ['create_note'] }]
      })
    )
    expect(pushed.textContent).toContain('Pushed to Harbor Desk.')
    expect(pushed.textContent).not.toContain('Polo Pre-Sales')

    const noTools = await mount(
      review({
        lines: [SPEECH],
        recap: answer('A different summary for the empty tool list.'),
        meetingMeta: meta,
        mcpConnections: [{ ...HARBOR, tools: [] }]
      })
    )
    await act(async () => {
      enabledNamed(noTools, 'Push to CRM')?.click()
    })
    expect(noTools.textContent).toContain("Harbor Desk has no tools in this key's scope")
    expect(noTools.textContent).not.toContain('Polo Pre-Sales')

    const picking = await mount(
      review({
        lines: [SPEECH],
        recap: answer('A third summary so the tool picker is a different payload.'),
        meetingMeta: meta,
        mcpConnections: [{ ...HARBOR, tools: ['create_note'] }]
      })
    )
    await act(async () => {
      enabledNamed(picking, 'Push to CRM')?.click()
    })
    expect(picking.textContent).toContain('Harbor Desk tool')
    expect(picking.textContent).not.toContain('Polo Pre-Sales')
  })
})

describe('Review names the meeting it sends', () => {
  const startedAt = SPEECH.t
  const crm: McpConnection = { ...HARBOR, tools: ['log_meeting'] }
  const page = (props: Partial<Parameters<typeof Review>[0]>): ReactElement => (
    <Review
      recap={answer('Ship the pilot on Friday.\n')}
      lines={[SPEECH]}
      startedAt={startedAt}
      savedPath="pilot.md"
      saveError={null}
      mcpConnections={[crm]}
      onOpenFolder={() => undefined}
      navigationGuard={new NavigationGuardService()}
      {...props}
    />
  )

  it('sends the saved title and date right after a call, and History knows that push', async () => {
    savedMeeting = { ok: true, lines: [SPEECH], title: 'Pilot plan', startedAt }
    const mcpPush = vi.fn(async (_push: { args: Record<string, unknown> }) => ({ ok: true }))
    const recallSetCrmPushed = vi.fn(async (_file: string, _key: string) => ({ ok: true }))
    const live = await mount(page({}))
    Object.assign(window.toto, { mcpPush, recallSetCrmPushed })
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10))
    })
    await act(async () => {
      enabledNamed(live, 'Push to CRM')?.click()
    })
    await act(async () => {
      enabledNamed(live, 'Confirm push')?.click()
    })
    const date = new Date(startedAt).toLocaleString()
    expect(mcpPush.mock.calls[0]?.[0].args).toMatchObject({ title: 'Pilot plan', date })
    act(() => root?.unmount())
    const past = await mount(
      page({
        isPastMeeting: true,
        recap: answer('Ship the pilot on Friday.'),
        meetingMeta: { title: 'Renamed plan', date },
        crmPushedKey: recallSetCrmPushed.mock.calls[0]?.[1]
      })
    )
    expect(past.textContent).not.toContain('Push to CRM')
  })

  it('asks the coach to link the call just ended without a name of its own', async () => {
    savedMeeting = { ok: true, lines: [SPEECH], title: 'Pilot plan', startedAt }
    await mount(page({ coach: { enabled: true, snapshot: null } }))
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10))
    })
    expect(contextLink.mock.calls).toEqual([[{ file: 'pilot.md', title: null }]])
  })

  it('uses the title of the summary while the meeting is not saved yet', async () => {
    const host = await mount(page({ savedPath: null, recap: answer('## Title\nPilot plan\n\n## Overview\nShip.') }))
    await act(async () => {
      enabledNamed(host, 'Push to CRM')?.click()
    })
    expect(host.textContent).toContain('Title: Pilot plan')
  })
})
