/**
 * Review after an empty listen: Generate must not be a silent no-op, Save must say why it is
 * disabled, and a click on a real transcript must change the screen before the handler settles.
 *
 * Vitest runs in node. This file drives the real Review with the same tiny DOM the consent-session
 * tests use, so a click updates state the way a browser click does.
 */
import { act, createElement, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TranscriptLine } from '@shared/transcript-line'
import type { AnswerState } from '../lib/ask-types'
import {
  cloudTrackLostMessage,
  cloudTrackReconnectingMessage,
  DROPPED_MSG,
  LOADING_DROPPED_MSG,
  MEETING_AUDIO_OFF_NOTE,
  MIC_LOST_MSG,
  MIC_UNAVAILABLE_NOTE,
  OFFLINE_MSG,
  RECONNECTING_MSG,
  THEM_LOST_MSG,
  THEM_SILENT_MSG
} from '../lib/listen-notes'
import { PARAKEET_STALLED_MSG } from '../lib/listen-parakeet-window'
import { publishSpeechProblem, readSpeechProblem } from '../lib/listen-stop-drain'
import { NavigationGuardService } from '../lib/navigation-guard'
import { Review } from './Review'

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

  // React writes a changed text here, not into textContent.
  get nodeValue(): string {
    return this.text
  }

  set nodeValue(value: string) {
    this.text = value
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
      recallRead: () => Promise.resolve({ ok: true, lines: [] }),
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

function named(node: MiniNode, label: string): MiniNode | undefined {
  return buttons(node).find((button) => buttonText(button) === label)
}

function enabledNamed(node: MiniNode, label: string): MiniNode | undefined {
  return buttons(node).find((button) => buttonText(button) === label && !button.disabled)
}

function hasAttr(node: MiniNode, name: string, value?: string): boolean {
  if (node.nodeType === 1 && node.hasAttribute(name) && (value === undefined || node.getAttribute(name) === value)) {
    return true
  }
  return node.childNodes.some((child) => hasAttr(child, name, value))
}

/** The cold-call section only. The summary panel also shows a writing orb, so pending checks stay here. */
function coldCallSection(node: MiniNode): MiniNode | undefined {
  if (node.nodeName === 'SECTION' && node.textContent.includes('Cold call coaching')) return node
  for (const child of node.childNodes) {
    const found = coldCallSection(child)
    if (found) return found
  }
  return undefined
}

function coachingPending(section: MiniNode | undefined): boolean {
  if (!section) return false
  return hasAttr(section, 'data-coaching-pending') || hasAttr(section, 'data-agent-status', 'writing')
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

/** Text of the Email recap outcome line under the action row (the first live region of that kind). */
function statusText(host: MiniNode): string {
  let found: MiniNode | undefined
  const walk = (node: MiniNode): void => {
    if (!found && node.nodeType === 1 && node.hasAttribute('data-email-recap-status')) found = node
    for (const child of node.childNodes) walk(child)
  }
  walk(host)
  return found?.textContent ?? ''
}

beforeEach(() => {
  openMailDraft.mockReset()
  openMailDraft.mockResolvedValue({ via: 'mail', opened: true, copied: false })
})

afterEach(() => {
  act(() => {
    root?.unmount()
  })
  root = null
})

async function mount(node: ReactElement, toto: Record<string, unknown> = {}): Promise<MiniNode> {
  const doc = installDocument()
  Object.assign((doc.defaultView as { toto: Record<string, unknown> }).toto, toto)
  const host = doc.createElement('div')
  doc.body.appendChild(host)
  root = createRoot(host as unknown as Element)
  await act(async () => {
    root?.render(node)
  })
  return host
}

const shown = (node: MiniNode | undefined): boolean => node !== undefined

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
  startedAt?: number
  mode?: string
}): ReactElement {
  return (
    <Review
      mode={props.mode ?? (props.coldCall ? 'cold-call' : 'general')}
      recap={props.recap === undefined ? null : props.recap}
      lines={props.lines ?? []}
      savedPath={props.savedPath ?? null}
      saveError={null}
      onOpenFolder={() => undefined}
      navigationGuard={new NavigationGuardService()}
      onSave={props.onSave}
      onDiscard={props.onDiscard}
      onGenerateFollowup={props.onGenerateFollowup}
      followupDraft={props.followupDraft}
      coldCall={props.coldCall}
      isPastMeeting={props.isPastMeeting}
      startedAt={props.startedAt}
      meetingMeta={props.isPastMeeting ? { title: 'Older note', date: '2026-01-02' } : undefined}
    />
  )
}

describe('Review after a listen with nothing to generate', () => {
  it('does not offer Generate on an empty listen, and Save explains why it is disabled', async () => {
    const onRetry = vi.fn()
    const onSave = vi.fn()
    const host = await mount(
      review({
        lines: [],
        onSave,
        onDiscard: () => undefined,
        coldCall: { coaching: null, onRetryCoaching: onRetry, booking: null, onBookMeetings: () => undefined }
      })
    )
    expect(shown(enabledNamed(host, 'Generate'))).toBe(false)
    expect(host.textContent).toContain(NOTHING)
    const save = named(host, 'Save')
    expect(save?.disabled).toBe(true)
    expect(save?.getAttribute('title') ?? '').toContain('Nothing was transcribed')
    expect(shown(named(host, 'Disregard'))).toBe(true)
    expect(onRetry).not.toHaveBeenCalled()
    expect(onSave).not.toHaveBeenCalled()
  })

  it('treats whitespace-only and provisional-only lines as nothing to generate', async () => {
    for (const lines of [[BLANK], [PROVISIONAL]]) {
      const onRetry = vi.fn()
      const host = await mount(
        review({
          lines,
          onSave: () => undefined,
          onDiscard: () => undefined,
          coldCall: { coaching: null, onRetryCoaching: onRetry, booking: null, onBookMeetings: () => undefined }
        })
      )
      expect(shown(enabledNamed(host, 'Generate'))).toBe(false)
      expect(host.textContent).toContain(NOTHING)
      act(() => {
        root?.unmount()
      })
      root = null
    }
  })

  it('MEETINGS-AC-31: shows Saved, not a Save button, when an empty listen has a saved copy', async () => {
    const host = await mount(
      review({
        lines: [],
        savedPath: '/notes/synthetic.md',
        onSave: () => undefined,
        onDiscard: () => undefined,
        coldCall: { coaching: null, onRetryCoaching: vi.fn(), booking: null, onBookMeetings: () => undefined }
      })
    )
    expect(named(host, 'Save')).toBeUndefined()
    expect(hasAttr(host, 'title', 'Saved automatically to your meetings folder.')).toBe(true)
    expect(host.textContent).toContain('Saved')
    expect(shown(enabledNamed(host, 'Generate'))).toBe(false)
    expect(shown(named(host, 'Disregard'))).toBe(true)
  })

  it('does not offer Generate for a past meeting that captured no speech', async () => {
    const host = await mount(
      review({
        lines: [],
        isPastMeeting: true,
        coldCall: { coaching: null, onRetryCoaching: vi.fn(), booking: null, onBookMeetings: () => undefined }
      })
    )
    expect(shown(enabledNamed(host, 'Generate'))).toBe(false)
    expect(shown(enabledNamed(host, 'Generate recap'))).toBe(false)
    expect(host.textContent).toContain(NOTHING)
  })
})

describe('Review Generate and Save when the listen has speech', () => {
  it('shows a pending state as soon as Generate is clicked, then an error if the handler rejects', async () => {
    let reject!: (error: Error) => void
    const pending = new Promise<void>((_resolve, rej) => {
      reject = rej
    })
    const onRetry = vi.fn(() => pending)
    const host = await mount(
      review({
        lines: [SPEECH],
        onSave: () => undefined,
        onDiscard: () => undefined,
        coldCall: { coaching: null, onRetryCoaching: onRetry, booking: null, onBookMeetings: () => undefined }
      })
    )
    const generate = enabledNamed(host, 'Generate')
    expect(shown(generate)).toBe(true)
    await act(async () => {
      generate?.click()
    })
    expect(onRetry).toHaveBeenCalledTimes(1)
    const section = coldCallSection(host)
    expect(coachingPending(section)).toBe(true)
    expect(shown(enabledNamed(section ?? host, 'Generate'))).toBe(false)

    await act(async () => {
      reject(new Error('Coaching did not start.'))
      await pending.catch(() => undefined)
    })
    expect(host.textContent).toContain('Coaching did not start.')
    expect(hasAttr(coldCallSection(host) ?? host, 'data-coaching-pending')).toBe(false)
    expect(shown(enabledNamed(coldCallSection(host) ?? host, 'Generate'))).toBe(true)
  })

  it('does not start a second Generate while the first is still pending', async () => {
    const onRetry = vi.fn(() => new Promise<void>(() => undefined))
    const host = await mount(
      review({
        lines: [SPEECH],
        coldCall: { coaching: null, onRetryCoaching: onRetry, booking: null, onBookMeetings: () => undefined }
      })
    )
    const generate = enabledNamed(host, 'Generate')
    await act(async () => {
      generate?.click()
      generate?.click()
    })
    expect(onRetry).toHaveBeenCalledTimes(1)
  })

  it('shows an error when Generate throws, including after the panel unmounts', async () => {
    const onRetry = vi.fn(() => {
      throw new Error('Coaching did not start.')
    })
    const host = await mount(
      review({
        lines: [SPEECH],
        coldCall: { coaching: null, onRetryCoaching: onRetry, booking: null, onBookMeetings: () => undefined }
      })
    )
    await act(async () => {
      enabledNamed(host, 'Generate')?.click()
    })
    expect(coldCallSection(host)?.textContent).toContain('Coaching did not start.')
    expect(hasAttr(coldCallSection(host) ?? host, 'data-coaching-pending')).toBe(false)

    let reject!: (error: Error) => void
    const pending = new Promise<void>((_resolve, rej) => {
      reject = rej
    })
    const late = vi.fn(() => pending)
    const again = await mount(
      review({
        lines: [SPEECH],
        coldCall: { coaching: null, onRetryCoaching: late, booking: null, onBookMeetings: () => undefined }
      })
    )
    await act(async () => {
      enabledNamed(again, 'Generate')?.click()
    })
    await act(async () => {
      root?.unmount()
    })
    root = null
    await act(async () => {
      reject(new Error('late /tmp/meetings/notes.md'))
      await pending.catch(() => undefined)
    })
  })

  it('hides a path from a rejected Generate and shows a plain error instead', async () => {
    const onRetry = vi.fn(() => {
      const rejected = Promise.reject(new Error('EACCES /tmp/meetings/notes.md'))
      rejected.catch(() => undefined)
      return rejected
    })
    const host = await mount(
      review({
        lines: [SPEECH],
        coldCall: { coaching: null, onRetryCoaching: onRetry, booking: null, onBookMeetings: () => undefined }
      })
    )
    await act(async () => {
      enabledNamed(host, 'Generate')?.click()
      await Promise.resolve()
    })
    expect(host.textContent).not.toContain('/tmp/meetings')
    expect(host.textContent).not.toContain('notes.md')
    expect(host.textContent).toMatch(/could not generate coaching/i)
  })

  it('leaves the pending state when coaching itself starts streaming', async () => {
    const onRetry = vi.fn(() => new Promise<void>(() => undefined))
    const coldCall = {
      coaching: null as AnswerState | null,
      onRetryCoaching: onRetry,
      booking: null,
      onBookMeetings: () => undefined
    }
    const host = await mount(review({ lines: [SPEECH], coldCall }))
    await act(async () => {
      enabledNamed(host, 'Generate')?.click()
    })
    expect(coachingPending(coldCallSection(host))).toBe(true)
    coldCall.coaching = answer('', true)
    await act(async () => {
      root?.render(review({ lines: [SPEECH], coldCall }))
    })
    const section = coldCallSection(host)
    expect(hasAttr(section ?? host, 'data-coaching-pending')).toBe(false)
    expect(hasAttr(section ?? host, 'data-agent-status', 'writing')).toBe(true)
  })

  it('enables Save and calls onSave, with immediate feedback while an async save is in flight', async () => {
    let resolve!: () => void
    const onSave = vi.fn(
      () =>
        new Promise<void>((res) => {
          resolve = res
        })
    )
    const host = await mount(review({ lines: [SPEECH], onSave, onDiscard: () => undefined }))
    const save = enabledNamed(host, 'Save')
    expect(shown(save)).toBe(true)
    await act(async () => {
      save?.click()
      save?.click()
    })
    expect(onSave).toHaveBeenCalledTimes(1)
    expect(host.textContent).toContain('Saving…')
    expect(named(host, 'Saving…')?.getAttribute('aria-label')).toBe('Saving…')
    expect(save?.disabled || named(host, 'Saving…')?.disabled).toBe(true)
    await act(async () => {
      resolve()
    })
    expect(shown(enabledNamed(host, 'Save'))).toBe(true)
    expect(host.textContent).not.toContain('Saving…')
  })

  it('shows a plain error when Save rejects, and does not echo a file path', async () => {
    const failure = Promise.reject(new Error('EACCES /tmp/meetings/notes.md'))
    failure.catch(() => undefined)
    const onSave = vi.fn(() => failure)
    const host = await mount(review({ lines: [SPEECH], onSave }))
    await act(async () => {
      enabledNamed(host, 'Save')?.click()
      await failure.catch(() => undefined)
    })
    expect(host.textContent).not.toContain('/tmp/meetings')
    expect(host.textContent).not.toContain('notes.md')
    expect(host.textContent).toMatch(/could not save/i)
  })

  it('does not offer a follow-up Generate when the recap is only whitespace', async () => {
    const onGenerateFollowup = vi.fn()
    const host = await mount(
      review({
        lines: [SPEECH],
        recap: answer(' \n\t '),
        onGenerateFollowup
      })
    )
    expect(shown(enabledNamed(host, 'Email recap'))).toBe(false)
    expect(named(host, 'Email recap')?.disabled).toBe(true)
    expect(shown(enabledNamed(host, 'Generate'))).toBe(false)
    expect(onGenerateFollowup).not.toHaveBeenCalled()
  })

  it('005-US1-AS1: one click on Email recap opens a ready email and never starts the AI follow-up', async () => {
    const onGenerateFollowup = vi.fn()
    const host = await mount(
      review({
        lines: [SPEECH],
        recap: answer('## Summary\nShip the pilot on **Friday**.\n\n## Action items\n- Send the deck | Owner: Ana'),
        onGenerateFollowup,
        isPastMeeting: true
      })
    )
    const email = enabledNamed(host, 'Email recap')
    expect(shown(email)).toBe(true)
    await act(async () => {
      email?.click()
    })
    expect(openMailDraft).toHaveBeenCalledTimes(1)
    const sent = openMailDraft.mock.calls[0][0]
    expect(sent.subject).toBe('Recap: Older note (2026-01-02)')
    expect(sent.body).toBe(
      [
        'Older note (2026-01-02)',
        '',
        'Action items',
        '- Send the deck | Owner: Ana',
        '',
        'Summary',
        'Ship the pilot on Friday.'
      ].join('\r\n')
    )
    expect(onGenerateFollowup).not.toHaveBeenCalled()
    expect(statusText(host)).toBe('Opened in your mail app.')
  })

  it('005-US1-AS1: dates the subject by the start time when the meeting is not saved yet', async () => {
    const host = await mount(review({ lines: [SPEECH], recap: answer('Ship it.'), startedAt: 1_735_689_600_000 }))
    await act(async () => {
      enabledNamed(host, 'Email recap')?.click()
    })
    expect(openMailDraft.mock.calls[0][0].subject).toBe(
      `Recap: Meeting (${new Date(1_735_689_600_000).toLocaleDateString()})`
    )
  })

  it('005-US2-AS3: the plain success line clears after a few seconds', async () => {
    vi.useFakeTimers()
    try {
      const host = await mount(review({ lines: [SPEECH], recap: answer('Ship it.') }))
      await act(async () => {
        enabledNamed(host, 'Email recap')?.click()
      })
      expect(statusText(host)).toBe('Opened in your mail app.')
      await act(async () => {
        vi.advanceTimersByTime(3900)
      })
      expect(statusText(host)).toBe('Opened in your mail app.')
      await act(async () => {
        vi.advanceTimersByTime(200)
      })
      expect(statusText(host)).toBe('')
    } finally {
      vi.useRealTimers()
    }
  })

  it('005-US2-AS1: says the full recap is on the clipboard when the text is too long for a link, and keeps saying it', async () => {
    vi.useFakeTimers()
    try {
      openMailDraft.mockResolvedValue({ via: 'mail', opened: true, copied: true })
      const host = await mount(review({ lines: [SPEECH], recap: answer('Ship it.') }))
      await act(async () => {
        enabledNamed(host, 'Email recap')?.click()
      })
      const note = 'Opened in your mail app. The full recap is on your clipboard: paste it into the email.'
      expect(statusText(host)).toBe(note)
      await act(async () => {
        vi.advanceTimersByTime(60_000)
      })
      expect(statusText(host)).toBe(note)
    } finally {
      vi.useRealTimers()
    }
  })

  it('005-US2-AS2: says the recap is copied when no mail app opened', async () => {
    openMailDraft.mockResolvedValue({ via: 'mail', opened: false, copied: true })
    const host = await mount(review({ lines: [SPEECH], recap: answer('Ship it.') }))
    await act(async () => {
      enabledNamed(host, 'Email recap')?.click()
    })
    expect(statusText(host)).toBe("Couldn't open your mail app. The recap is copied: paste it into a new email.")
  })

  it('005-US2-AS2: never claims a copy when the main process did not answer', async () => {
    openMailDraft.mockRejectedValue(new Error('Not signed in.'))
    const host = await mount(review({ lines: [SPEECH], recap: answer('Ship it.') }))
    await act(async () => {
      enabledNamed(host, 'Email recap')?.click()
    })
    expect(statusText(host)).toContain("Couldn't open your mail app.")
    expect(statusText(host)).not.toContain('copied')
  })

  it('005-SC-003: a new click replaces the previous outcome', async () => {
    openMailDraft.mockResolvedValueOnce({ via: 'mail', opened: false, copied: true })
    const host = await mount(review({ lines: [SPEECH], recap: answer('Ship it.') }))
    await act(async () => {
      enabledNamed(host, 'Email recap')?.click()
    })
    expect(statusText(host)).toContain("Couldn't open")
    await act(async () => {
      enabledNamed(host, 'Email recap')?.click()
    })
    expect(statusText(host)).toBe('Opened in your mail app.')
    expect(openMailDraft).toHaveBeenCalledTimes(2)
  })

  it('005-US3-AS1: offers Draft with AI before a follow-up draft exists, and it starts the AI follow-up', async () => {
    const onGenerateFollowup = vi.fn()
    const host = await mount(review({ lines: [SPEECH], recap: answer('Ship it.'), onGenerateFollowup }))
    const draft = enabledNamed(host, 'Draft with AI')
    expect(shown(draft)).toBe(true)
    await act(async () => {
      draft?.click()
    })
    expect(onGenerateFollowup).toHaveBeenCalledTimes(1)
    expect(openMailDraft).not.toHaveBeenCalled()
  })

  it('005-US3-AS1: drops Draft with AI once a follow-up draft exists', async () => {
    const host = await mount(
      review({
        lines: [SPEECH],
        recap: answer('Ship it.'),
        onGenerateFollowup: () => undefined,
        followupDraft: answer('Hello team,')
      })
    )
    expect(shown(named(host, 'Draft with AI'))).toBe(false)
  })

  it('005-FR-008: Open in Mail on the AI follow-up uses the fixed handler and shows the same outcomes', async () => {
    openMailDraft.mockResolvedValue({ via: 'mail', opened: true, copied: true })
    const host = await mount(
      review({
        lines: [SPEECH],
        recap: answer('Ship it.'),
        onGenerateFollowup: () => undefined,
        followupDraft: answer('Hello team,')
      })
    )
    await act(async () => {
      enabledNamed(host, 'Open in Mail')?.click()
    })
    expect(openMailDraft).toHaveBeenCalledWith({ subject: 'Follow-up', body: 'Hello team,' })
    expect(host.textContent).toContain('The full recap is on your clipboard')
  })

  it('Open in Mail and Create Outlook draft take the subject line the AI wrote out of the body', async () => {
    const outlookCreateDraft = vi.fn(() => Promise.resolve({ ok: true }))
    const host = await mount(
      review({
        lines: [SPEECH],
        recap: answer('Ship it.'),
        onGenerateFollowup: () => undefined,
        followupDraft: answer('Subject: Next steps\n\nHello team,')
      }),
      {
        getSettings: () => Promise.resolve({}),
        outlookWriteStatus: () => Promise.resolve({ signedIn: true, canDraft: true }),
        outlookCreateDraft
      }
    )
    await act(async () => {
      enabledNamed(host, 'Open in Mail')?.click()
    })
    await act(async () => {
      enabledNamed(host, 'Create Outlook draft')?.click()
    })
    expect(openMailDraft).toHaveBeenCalledWith({ subject: 'Next steps', body: 'Hello team,' })
    expect(outlookCreateDraft).toHaveBeenCalledWith({ subject: 'Next steps', body: 'Hello team,' })
  })

  it('Copy on the AI follow-up leaves the subject line out', async () => {
    const writeText = vi.fn(() => Promise.resolve())
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    try {
      const host = await mount(
        review({
          lines: [SPEECH],
          recap: answer('Ship it.'),
          onGenerateFollowup: () => undefined,
          followupDraft: answer('Subject: Next steps\n\nHello team,')
        })
      )
      await act(async () => {
        enabledNamed(host, 'Copy')?.click()
      })
      expect(writeText).toHaveBeenCalledWith('Hello team,')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('disables Save with a reason while the summary is still streaming', async () => {
    const host = await mount(review({ lines: [SPEECH], onSave: () => undefined, recap: answer('', true) }))
    const save = named(host, 'Save')
    expect(save?.disabled).toBe(true)
    expect(save?.getAttribute('title') ?? '').toContain('Wait for the summary')
  })

  it('calls a synchronous Save only once when the button is clicked twice', async () => {
    const onSave = vi.fn()
    const host = await mount(review({ lines: [SPEECH], onSave }))
    const save = enabledNamed(host, 'Save')
    await act(async () => {
      save?.click()
      save?.click()
    })
    expect(onSave).toHaveBeenCalledTimes(1)
    expect(host.textContent).not.toContain('Saving…')
  })

  it('calls a throwing Generate only once and shows the error', async () => {
    const onRetry = vi.fn(() => {
      throw new Error('Coaching did not start.')
    })
    const host = await mount(
      review({
        lines: [SPEECH],
        coldCall: { coaching: null, onRetryCoaching: onRetry, booking: null, onBookMeetings: () => undefined }
      })
    )
    const generate = enabledNamed(host, 'Generate')
    await act(async () => {
      generate?.click()
      generate?.click()
    })
    expect(onRetry).toHaveBeenCalledTimes(1)
    expect(coldCallSection(host)?.textContent).toContain('Coaching did not start.')
    expect(hasAttr(coldCallSection(host) ?? host, 'data-coaching-pending')).toBe(false)
  })

  it('calls a throwing Save only once and shows a plain error', async () => {
    const onSave = vi.fn(() => {
      throw new Error('EACCES /tmp/meetings/notes.md')
    })
    const host = await mount(review({ lines: [SPEECH], onSave }))
    const save = enabledNamed(host, 'Save')
    await act(async () => {
      save?.click()
      save?.click()
    })
    expect(onSave).toHaveBeenCalledTimes(1)
    expect(host.textContent).toMatch(/could not save/i)
    expect(host.textContent).not.toContain('/tmp/meetings')
    expect(host.textContent).not.toContain('notes.md')
  })

  it('does not keep a follow-up Retry for a whitespace recap that already failed', async () => {
    const onGenerateFollowup = vi.fn()
    const host = await mount(
      review({
        lines: [SPEECH],
        recap: answer(' \n '),
        onGenerateFollowup,
        followupDraft: answer('', false, 'The draft could not be written.')
      })
    )
    expect(shown(enabledNamed(host, 'Email recap'))).toBe(false)
    expect(host.textContent).not.toContain('The draft could not be written.')
    expect(onGenerateFollowup).not.toHaveBeenCalled()
  })

  it('does not offer Retry coaching when an error is left on a listen with no speech', async () => {
    const onRetry = vi.fn()
    const host = await mount(
      review({
        lines: [],
        coldCall: {
          coaching: answer('', false, 'Coaching stopped.'),
          onRetryCoaching: onRetry,
          booking: null,
          onBookMeetings: () => undefined
        }
      })
    )
    expect(shown(enabledNamed(host, 'Retry'))).toBe(false)
    expect(host.textContent).toContain('Coaching stopped.')
    expect(onRetry).not.toHaveBeenCalled()
  })
})

// What Listen said while it ran is not why the finished meeting is empty: after Stop it is said in the past tense.
describe('Review after Stop, when a live note was the last thing Listen said', () => {
  afterEach(() => publishSpeechProblem(null, false))

  it.each([
    [THEM_SILENT_MSG, /^Nothing was heard\. Check the call volume/],
    [
      MEETING_AUDIO_OFF_NOTE,
      /^Nothing was heard\. Meeting audio was off.*Screen Recording is on.*start Listen again\.$/
    ],
    [THEM_LOST_MSG, /^Nothing was heard\. Check the call volume/],
    [MIC_LOST_MSG, /^Nothing was transcribed because microphone input stopped/],
    [OFFLINE_MSG, /^Nothing was transcribed because the speech model had not loaded/],
    [RECONNECTING_MSG, /^Nothing was transcribed because the speech model had not loaded/],
    [cloudTrackReconnectingMessage('you'), /^Nothing was transcribed\. .*your microphone dropped/],
    [cloudTrackReconnectingMessage('them'), /^Nothing was transcribed\. .*the other side dropped/],
    [cloudTrackLostMessage('you'), /^Nothing was transcribed\. .*your microphone dropped/],
    [cloudTrackLostMessage('them'), /^Nothing was transcribed\. .*the other side dropped/],
    [LOADING_DROPPED_MSG, /^Nothing was transcribed because the speech model was still loading/],
    [DROPPED_MSG, /^Nothing was transcribed because transcription fell behind/],
    [PARAKEET_STALLED_MSG, /^Nothing was transcribed because speech recognition failed/]
  ])('%s is not shown as the reason', async (note, past) => {
    publishSpeechProblem(note, false)
    const host = await mount(review({ lines: [], onSave: () => undefined, onDiscard: () => undefined }))
    expect(host.textContent).not.toContain(note)
    expect(readSpeechProblem()).toMatch(past)
    expect(host.textContent).toContain(readSpeechProblem()!)
    expect(named(host, 'Save')?.getAttribute('title')).toBe(readSpeechProblem())
  })

  it('says the microphone could not be opened and offers its settings', async () => {
    publishSpeechProblem(MIC_UNAVAILABLE_NOTE, false)
    const host = await mount(review({ lines: [] }))
    const open = vi.fn(async () => undefined)
    Object.assign((globalThis as unknown as { window: { toto: object } }).window.toto, { openPermissionSettings: open })
    expect(host.textContent).toContain('Nothing was transcribed because the microphone could not be opened.')
    // The same note covers a missing or busy microphone, so the next step names those too.
    expect(host.textContent).toContain('Check that a microphone is connected, free and allowed for Métis')
    expect(host.textContent).not.toContain('Listening to system audio only')
    await act(async () => {
      named(host, 'Open Microphone settings')?.click()
    })
    expect(open).toHaveBeenCalledWith('microphone')
  })

  it("does not give the last meeting's lost speech as the reason for this one", () => {
    publishSpeechProblem('Last meeting: About 3 seconds of speech could not be transcribed.', false)
    expect(readSpeechProblem()).toBeNull()
  })

  it('keeps a real failure that was added to a live note', async () => {
    publishSpeechProblem(`${THEM_SILENT_MSG} About 3 seconds of speech could not be transcribed.`, false)
    expect(readSpeechProblem()).toBe('About 3 seconds of speech could not be transcribed.')
  })
})

describe('the entities of a meeting marked confidential', () => {
  it('leave the page with the mark and come back when it is taken off', async () => {
    const host = await mount(review({ lines: [SPEECH], savedPath: '/notes/synthetic.md', isPastMeeting: true }), {
      brainStatus: () => Promise.resolve({ enabled: true }),
      brainMeetingExtraction: () =>
        Promise.resolve({ account: null, deal: null, people: [{ name: 'Ada Quill', confidence: 'EXTRACTED' }] }),
      brainRead: () => Promise.resolve({ people: [], accounts: [], deals: [] })
    })
    const settle = (): Promise<void> => act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)))
    const mark = async (): Promise<void> => {
      const toggle = buttons(host).find((button) => buttonText(button).startsWith('Confidential:'))
      await act(async () => {
        toggle?.click()
      })
      await settle()
    }
    await settle()
    expect(host.textContent).toContain('In this meeting')
    await mark()
    expect(host.textContent).not.toContain('In this meeting')
    expect(host.textContent).not.toContain('Ada Quill')
    await mark()
    expect(host.textContent).toContain('In this meeting')
  })
})
