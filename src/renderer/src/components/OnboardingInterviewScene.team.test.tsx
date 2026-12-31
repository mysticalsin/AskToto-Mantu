import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  draftsFromAnswers,
  type InterviewConfirmResult,
  type InterviewDraft,
  type InterviewProposeResult,
  type InterviewView
} from '@shared/onboarding-interview'
import { resetSilentAssistantCreate, type SilentAssistantApi } from '../lib/onboarding-interview'
import { OnboardingInterviewScene } from './OnboardingInterviewScene'

const view = (over: Partial<InterviewView> = {}): InterviewView => ({
  status: 'in-progress',
  step: 4,
  answers: { role: 'sales', meetings: ['client'], outcome: 'actions', tone: 'brief' },
  drafts: draftsFromAnswers({ role: 'sales', meetings: ['client'], outcome: 'actions', tone: 'brief' }),
  createdIds: [],
  ...over
})

const html = (initial: InterviewView): string =>
  renderToStaticMarkup(createElement(OnboardingInterviewScene, { initial, onContinue: () => {} }))

describe('the role interview does not stop on a team slide', () => {
  it('does not render the team step once the four questions are answered', () => {
    const markup = html(view())
    expect(markup).not.toMatch(/Here[’']s your team/i)
    expect(markup).not.toContain('onboard-interview-card')
    expect(markup).not.toContain('Not now')
    expect(markup).not.toContain('Rename any of them')
    expect(markup).not.toContain('scene-enter')
    expect(markup).toContain('Saving your answers.')
  })

  it('does not render the team step for a restored proposal or a declined resume', () => {
    const proposed = html(view({ status: 'proposed' }))
    expect(proposed).toContain('Saving your answers.')
    expect(proposed).not.toMatch(/Here[’']s your team/i)
    const declined = html(view({ status: 'declined' }))
    expect(declined).toContain('Continuing.')
    expect(declined).not.toContain('onboard-interview-card')
  })

  it('keeps a completed interview on the summary, so replay does not rebuild the team', () => {
    const markup = html(view({ status: 'complete', createdIds: ['a'] }))
    expect(markup).toContain('Your answers are saved')
    expect(markup).not.toMatch(/assistant/i)
    expect(markup).toContain('Start over')
    expect(markup).not.toMatch(/Here[’']s your team/i)
  })

  it('keeps the four question dots and creates assistants from defaults, not a fifth slide', () => {
    const markup = html(view({ step: 0, answers: {}, drafts: [] }))
    expect(markup).toContain('What do you do?')
    expect(markup).toContain('1 of 4')
    expect(markup).not.toMatch(/Here[’']s your team/i)
  })
})

/** Enough of a document for createRoot to run the interview effect. Node has no DOM. */
class DomNode {
  nodeType = 1
  nodeName: string
  tagName: string
  childNodes: DomNode[] = []
  parentNode: DomNode | null = null
  ownerDocument: DomDoc
  namespaceURI: string | null
  text = ''
  className = ''
  value = ''
  disabled = false
  style: { setProperty: (name: string, value: string) => void; getPropertyValue: (name: string) => string }
  private attributes = new Map<string, string>()

  constructor(doc: DomDoc, name: string, namespace: string | null = null) {
    this.ownerDocument = doc
    this.nodeName = name.toUpperCase()
    this.tagName = this.nodeName
    this.namespaceURI = namespace
    const bag: Record<string, string> = {}
    this.style = Object.assign(bag, {
      setProperty: (name: string, value: string) => {
        bag[name] = value
      },
      getPropertyValue: (name: string) => bag[name] ?? ''
    })
  }

  get nodeValue(): string | null {
    return this.nodeType === 1 ? null : this.text
  }

  set nodeValue(value: string | null) {
    this.text = value ?? ''
  }

  get textContent(): string {
    if (this.nodeType === 3 || this.nodeType === 8) return this.text
    return this.childNodes.map((child) => child.textContent).join('')
  }

  set textContent(value: string) {
    this.childNodes = []
    if (value) this.appendChild(this.ownerDocument.createTextNode(value))
  }

  get firstChild(): DomNode | null {
    return this.childNodes[0] ?? null
  }

  get nextSibling(): DomNode | null {
    const siblings = this.parentNode?.childNodes
    if (!siblings) return null
    return siblings[siblings.indexOf(this) + 1] ?? null
  }

  appendChild<T extends DomNode>(child: T): T {
    child.parentNode?.removeChild(child)
    child.parentNode = this
    this.childNodes.push(child)
    return child
  }

  insertBefore<T extends DomNode>(child: T, before: DomNode | null): T {
    if (!before) return this.appendChild(child)
    child.parentNode?.removeChild(child)
    child.parentNode = this
    const at = this.childNodes.indexOf(before)
    if (at < 0) this.childNodes.push(child)
    else this.childNodes.splice(at, 0, child)
    return child
  }

  removeChild<T extends DomNode>(child: T): T {
    const at = this.childNodes.indexOf(child)
    if (at >= 0) this.childNodes.splice(at, 1)
    child.parentNode = null
    return child
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, String(value))
    if (name === 'class') this.className = String(value)
  }

  setAttributeNS(_namespace: string, name: string, value: string): void {
    this.setAttribute(name, value)
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name)
  }

  addEventListener(): void {
    return undefined
  }

  removeEventListener(): void {
    return undefined
  }
}

class DomDoc extends DomNode {
  nodeType = 9
  nodeName = '#document'
  documentElement: DomNode
  body: DomNode

  constructor() {
    super(null as unknown as DomDoc, '#document')
    this.ownerDocument = this
    this.documentElement = new DomNode(this, 'html')
    this.body = new DomNode(this, 'body')
    this.appendChild(this.documentElement)
    this.documentElement.appendChild(this.body)
  }

  createElement(name: string): DomNode {
    return new DomNode(this, name)
  }

  createElementNS(namespace: string, name: string): DomNode {
    return new DomNode(this, name, namespace)
  }

  createTextNode(text: string): DomNode {
    const node = new DomNode(this, '#text')
    node.nodeType = 3
    node.text = text
    return node
  }

  createComment(text: string): DomNode {
    const node = new DomNode(this, '#comment')
    node.nodeType = 8
    node.text = text
    return node
  }
}

function installDom(): void {
  const doc = new DomDoc()
  const view = {
    document: doc,
    HTMLElement: DomNode,
    HTMLIFrameElement: class HTMLIFrameElement {},
    Element: DomNode,
    Node: DomNode,
    SVGElement: DomNode,
    navigator: { userAgent: 'test' },
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    requestAnimationFrame: (fn: () => void) => setTimeout(fn, 0),
    cancelAnimationFrame: (id: number) => clearTimeout(id),
    setTimeout,
    clearTimeout
  }
  Object.assign(doc, { defaultView: view })
  vi.stubGlobal('document', doc)
  vi.stubGlobal('window', view)
  vi.stubGlobal('HTMLElement', DomNode)
  vi.stubGlobal('Element', DomNode)
  vi.stubGlobal('Node', DomNode)
  vi.stubGlobal('SVGElement', DomNode)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
}

const proposalId = 'ab'.repeat(16)
const previewHash = 'cd'.repeat(32)
const createdIds = ['1', '2', '3'].map((digit) => `a_${digit.padStart(32, '0')}`)

function proposeOk(drafts: InterviewDraft[]): InterviewProposeResult {
  return {
    ok: true,
    proposalId,
    previewHash,
    expiresAt: 1,
    items: drafts.map((draft) => ({ name: draft.name, base: draft.base, instructions: draft.instructions }))
  }
}

function confirmOk(ids: string[]): InterviewConfirmResult {
  return {
    ok: true,
    createdCount: ids.length,
    view: {
      status: 'complete',
      step: 4,
      answers: view().answers,
      drafts: [],
      createdIds: ids
    }
  }
}

describe('the answered interview creates assistants and continues', () => {
  let root: Root | null = null

  beforeEach(() => {
    resetSilentAssistantCreate()
    installDom()
  })

  afterEach(() => {
    act(() => root?.unmount())
    root = null
    vi.unstubAllGlobals()
  })

  async function mount(initial: InterviewView, onContinue: (count: number) => void): Promise<DomNode> {
    const host = document.body.appendChild(document.createElement('div')) as DomNode
    root = createRoot(host as unknown as Element)
    await act(async () => {
      root?.render(createElement(OnboardingInterviewScene, { initial, onContinue }))
    })
    return host
  }

  async function settle(): Promise<void> {
    for (let i = 0; i < 8; i += 1) {
      await act(async () => {
        await Promise.resolve()
      })
    }
  }

  function bridge(api: SilentAssistantApi): void {
    ;(window as unknown as { toto: { onboardingInterview: SilentAssistantApi } }).toto = {
      onboardingInterview: api
    }
  }

  it('proposes three included drafts, confirms once, and continues with the created count', async () => {
    const propose = vi.fn(async (drafts: InterviewDraft[]) => proposeOk(drafts))
    const confirm = vi.fn(async () => confirmOk(createdIds))
    const onContinue = vi.fn()
    bridge({ save: async () => ({ ok: true }), propose, confirm })
    await mount(view(), onContinue)
    await settle()
    expect(propose).toHaveBeenCalledTimes(1)
    const drafts = propose.mock.calls[0]?.[0] ?? []
    expect(drafts).toHaveLength(3)
    expect(drafts.every((draft) => draft.include)).toBe(true)
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(confirm).toHaveBeenCalledWith(proposalId, previewHash)
    expect(onContinue).toHaveBeenCalledTimes(1)
    expect(onContinue).toHaveBeenCalledWith(createdIds.length)
  })

  it('stays on the first question and does not propose or continue', async () => {
    const propose = vi.fn()
    const onContinue = vi.fn()
    bridge({ save: async () => ({ ok: true }), propose, confirm: vi.fn() })
    const host = await mount(view({ step: 0, answers: {}, drafts: [] }), onContinue)
    await settle()
    expect(host.textContent).toContain('What do you do?')
    expect(propose).not.toHaveBeenCalled()
    expect(onContinue).not.toHaveBeenCalled()
  })

  it('continues with no assistants when the bridge has no propose function', async () => {
    const confirm = vi.fn()
    const onContinue = vi.fn()
    bridge({ save: async () => ({ ok: true }), confirm })
    await mount(view(), onContinue)
    await settle()
    expect(confirm).not.toHaveBeenCalled()
    expect(onContinue).toHaveBeenCalledTimes(1)
    expect(onContinue).toHaveBeenCalledWith(0)
  })

  it('continues with no assistants when propose throws', async () => {
    const onContinue = vi.fn()
    bridge({
      save: async () => ({ ok: true }),
      propose: async () => {
        throw new Error('propose failed')
      },
      confirm: vi.fn()
    })
    await mount(view(), onContinue)
    await settle()
    expect(onContinue).toHaveBeenCalledTimes(1)
    expect(onContinue).toHaveBeenCalledWith(0)
  })

  it('continues when the interview bridge is missing', async () => {
    const onContinue = vi.fn()
    await mount(view(), onContinue)
    await settle()
    expect(onContinue).toHaveBeenCalledTimes(1)
    expect(onContinue).toHaveBeenCalledWith(0)
  })

  it('proposes three included defaults when step 4 has no answers', async () => {
    const propose = vi.fn(async (drafts: InterviewDraft[]) => proposeOk(drafts))
    const confirm = vi.fn(async () => confirmOk(createdIds))
    const onContinue = vi.fn()
    bridge({ save: async () => ({ ok: true }), propose, confirm })
    await mount(view({ answers: {}, drafts: [] }), onContinue)
    await settle()
    const drafts = propose.mock.calls[0]?.[0] ?? []
    expect(propose).toHaveBeenCalledTimes(1)
    expect(drafts).toHaveLength(3)
    expect(drafts.every((draft) => draft.include)).toBe(true)
    expect(onContinue).toHaveBeenCalledWith(createdIds.length)
  })

  it('continues a declined resume without proposing', async () => {
    const propose = vi.fn()
    const onContinue = vi.fn()
    bridge({ propose, confirm: vi.fn() })
    const host = await mount(view({ status: 'declined' }), onContinue)
    await settle()
    expect(host.textContent).toContain('Continuing.')
    expect(propose).not.toHaveBeenCalled()
    expect(onContinue).toHaveBeenCalledTimes(1)
    expect(onContinue).toHaveBeenCalledWith(0)
  })
})
