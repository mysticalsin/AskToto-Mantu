import { act, createElement, type ComponentType } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PublicSettings } from '@shared/ipc'
import { provisionalOnboardingSettings } from '../lib/onboarding-boot'
import { ONBOARDING_RESUME_SETUP_KEY } from './OnboardingScreenSetup'

vi.mock('../lib/onboarding-demo-prefetch', () => ({
  prefetchOnboardingDemoChunks: () => undefined
}))

const AI_DETECT_TIMEOUT_COPY = 'Could not check local AI tools. Press Connect CLI to try again.'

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
  type = ''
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
    if (name === 'type') this.type = String(value)
    if (name === 'disabled') this.disabled = value !== 'false'
  }

  getAttribute(name: string): string | null {
    if (name === 'type' && this.type) return this.type
    if (name === 'value' && this.value) return this.value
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
  const attrAt = selector.indexOf('[')
  if (attrAt > 0 && selector.endsWith(']')) {
    const tag = selector.slice(0, attrAt)
    if (tag && node.tagName !== tag.toUpperCase()) return false
    return matches(node, selector.slice(attrAt))
  }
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

function hanging(): Promise<never> {
  return new Promise(() => undefined)
}

function installToto(): { save: ReturnType<typeof vi.fn>; propose: ReturnType<typeof vi.fn> } {
  const save = vi.fn(hanging)
  const propose = vi.fn(hanging)
  const target: Record<string, unknown> = {
    onboardingInterview: { load: vi.fn(hanging), save, propose, setupEnded: vi.fn(hanging) },
    aiClisDetect: vi.fn(hanging),
    cliVerifySessions: vi.fn(hanging),
    getSettings: vi.fn(hanging)
  }
  ;(window as unknown as { toto: unknown }).toto = new Proxy(target, {
    get(current, prop, receiver) {
      if (typeof prop !== 'string') return Reflect.get(current, prop, receiver)
      if (prop in current) return Reflect.get(current, prop, receiver)
      const fn = prop.startsWith('on') ? vi.fn(() => () => undefined) : vi.fn(hanging)
      current[prop] = fn
      return fn
    }
  })
  return { save, propose }
}

async function loadExperience(): Promise<ComponentType<Record<string, unknown>>> {
  vi.resetModules()
  const mod = await import('./OnboardingExperience')
  return mod.OnboardingExperience as unknown as ComponentType<Record<string, unknown>>
}

function findButton(scope: MiniNode, label: string): MiniNode | null {
  return scope.querySelectorAll('button').find((node) => node.textContent.trim() === label) ?? null
}

async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

describe('OnboardingExperience does not finish itself', () => {
  let root: Root | null = null

  afterEach(() => {
    act(() => root?.unmount())
    root = null
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('stays on hero for 60s with a fresh profile and never writes done, profile, or mode', async () => {
    vi.useFakeTimers()
    installRendererDom()
    const calls = installToto()
    const settings = provisionalOnboardingSettings()
    settings.profile = { ...settings.profile, name: '' }
    settings.onboardingDone = false
    const patch = vi.fn(async (body: Partial<PublicSettings>) => ({ ...settings, ...body }))
    const onDone = vi.fn(async () => undefined)
    const host = document.body.appendChild(document.createElement('div')) as MiniNode
    const OnboardingExperience = await loadExperience()
    root = createRoot(host as unknown as Element)
    await act(async () => {
      root?.render(
        createElement(OnboardingExperience, {
          settings,
          patch,
          onDone,
          authReady: true
        })
      )
    })
    for (let second = 0; second < 60; second += 1) await advance(1_000)
    expect(host.textContent).toContain('Your on-device meeting copilot.')
    expect(host.textContent).not.toContain('Your setup')
    expect(host.textContent).not.toContain("You're in the meeting.")
    for (const [body] of patch.mock.calls) {
      expect(body).not.toHaveProperty('onboardingDone')
      expect(body).not.toHaveProperty('profile')
      expect(body).not.toHaveProperty('mode')
    }
    expect(onDone).not.toHaveBeenCalled()
    expect(calls.save).not.toHaveBeenCalled()
    expect(calls.propose).not.toHaveBeenCalled()
  })

  it('leaves the Métis AI row when settings never arrive and the CLI probe hangs', async () => {
    vi.useFakeTimers()
    installRendererDom()
    installToto()
    window.localStorage.setItem(ONBOARDING_RESUME_SETUP_KEY, '1')
    const OnboardingExperience = await loadExperience()
    const host = document.body.appendChild(document.createElement('div')) as MiniNode
    root = createRoot(host as unknown as Element)
    await act(async () => {
      root?.render(
        createElement(OnboardingExperience, {
          onDone: async () => undefined,
          authReady: true,
          patch: async (body: Partial<PublicSettings>) => body as PublicSettings
        })
      )
    })
    expect(host.textContent).toContain('Your setup')
    expect(host.textContent).toContain('Métis AI')
    for (let second = 0; second < 8; second += 1) await advance(1_000)
    // The 8s probe starts after the stagger, so an 8s mount is still inside the CLI wait.
    expect(host.textContent).not.toMatch(/settings did not load/i)
    for (let second = 0; second < 6; second += 1) await advance(1_000)
    expect(host.textContent).toMatch(/settings did not load/i)
    expect(host.textContent).not.toMatch(/Métis AI[\s\S]*Checking/)
  })

  it('shows an inline AI status within 8s when settings exist but detection hangs', async () => {
    vi.useFakeTimers()
    installRendererDom()
    installToto()
    window.localStorage.setItem(ONBOARDING_RESUME_SETUP_KEY, '1')
    const settings = provisionalOnboardingSettings()
    settings.providerReady = false
    const OnboardingExperience = await loadExperience()
    const host = document.body.appendChild(document.createElement('div')) as MiniNode
    root = createRoot(host as unknown as Element)
    await act(async () => {
      root?.render(
        createElement(OnboardingExperience, {
          settings,
          patch: async (body: Partial<PublicSettings>) => ({ ...settings, ...body }),
          onDone: async () => undefined,
          authReady: true
        })
      )
    })
    for (let second = 0; second < 8; second += 1) await advance(1_000)
    expect(host.textContent).toContain(AI_DETECT_TIMEOUT_COPY)
    expect(host.textContent).not.toMatch(/not configured yet/i)
    for (let second = 0; second < 6; second += 1) await advance(1_000)
    expect(host.textContent).toMatch(/not configured yet/i)
  })

  it('gives the CLI probe a full 8s after a 6s setup stagger', async () => {
    vi.useFakeTimers()
    installRendererDom()
    installToto()
    const toto = (window as unknown as { toto: Record<string, unknown> }).toto
    toto.speechPackState = vi.fn(async () => ({
      components: [],
      packageProfile: {
        status: 'legacy-full',
        profile: 'full',
        identity: null,
        platform: null,
        arch: null,
        reason: null
      }
    }))
    const verify = vi.fn(
      () =>
        new Promise((resolve) => {
          setTimeout(() => {
            resolve({
              providerReady: true,
              provider: 'cloudflare',
              cliConnected: {},
              lastClickedCli: null
            })
          }, 7_999)
        })
    )
    toto.cliVerifySessions = verify
    window.localStorage.setItem(ONBOARDING_RESUME_SETUP_KEY, '1')
    const OnboardingExperience = await loadExperience()
    const host = document.body.appendChild(document.createElement('div')) as MiniNode
    root = createRoot(host as unknown as Element)
    await act(async () => {
      root?.render(
        createElement(OnboardingExperience, {
          onDone: async () => undefined,
          authReady: true,
          patch: async (body: Partial<PublicSettings>) => body as PublicSettings
        })
      )
    })
    await advance(6_000)
    expect(verify).toHaveBeenCalledTimes(1)
    await advance(2_000)
    expect(verify).toHaveBeenCalledTimes(2)
    expect(host.textContent).not.toContain('settings did not load')
    expect(host.textContent).not.toContain('Ready: Cloudflare AI connected')
    await advance(7_000)
    expect(host.textContent).toContain('Ready: Cloudflare AI connected')
    expect(host.textContent).not.toContain('settings did not load')
  })

  it('clears the setup resume marker only after finish succeeds', async () => {
    vi.useFakeTimers()
    installRendererDom()
    installToto()
    const storage = window.localStorage
    storage.setItem(ONBOARDING_RESUME_SETUP_KEY, '1')
    const settings = provisionalOnboardingSettings()
    settings.profile = { ...settings.profile, name: 'Ada' }
    const onDone = vi.fn(async () => undefined)
    const OnboardingExperience = await loadExperience()
    const host = document.body.appendChild(document.createElement('div')) as MiniNode
    root = createRoot(host as unknown as Element)
    await act(async () => {
      root?.render(
        createElement(OnboardingExperience, {
          settings,
          patch: async (body: Partial<PublicSettings>) => ({ ...settings, ...body }),
          onDone,
          authReady: true
        })
      )
    })
    const footer = host.querySelector('[data-setup-footer]')
    expect(footer?.textContent).toContain('Continue')
    await act(async () => {
      findButton(footer as MiniNode, 'Continue')?.click()
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(host.textContent).toContain('How should Métis show up?')
    const inputs = host.querySelectorAll('input')
    const consent =
      host.querySelector('input[type="checkbox"]') ?? inputs.find((node) => node.type === 'checkbox') ?? null
    expect(consent, inputs.map((node) => node.type || node.getAttribute('type') || 'unset').join(',')).toBeTruthy()
    if (!consent) throw new Error('missing recording-consent checkbox')
    await act(async () => {
      consent.click()
      await vi.advanceTimersByTimeAsync(0)
    })
    const personalizeContinue = findButton(host, 'Continue')
    expect(personalizeContinue?.disabled).toBe(false)
    await act(async () => {
      personalizeContinue?.click()
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(host.textContent).toContain('Get started')
    storage.setItem(ONBOARDING_RESUME_SETUP_KEY, '1')
    await act(async () => {
      findButton(host, 'Get started')?.click()
      await vi.advanceTimersByTimeAsync(0)
      await Promise.resolve()
    })
    expect(onDone).toHaveBeenCalledTimes(1)
    expect(storage.getItem(ONBOARDING_RESUME_SETUP_KEY)).toBeNull()
  })
})
