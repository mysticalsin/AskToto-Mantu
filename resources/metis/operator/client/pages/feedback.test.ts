import { describe, expect, it } from 'vitest'
import { feedbackDecisionBody, mountFeedbackInbox, type FeedbackEl, type FeedbackHost } from './feedback'

const ID = '11111111-1111-4111-8111-000000000041'

interface TestEl extends FeedbackEl {
  listeners: Array<{ type?: string; fn?: (event: unknown) => void }>
  value: string
  virtual: Map<string, TestEl>
  removeAttribute(name: string): void
}

function htmlHas(html: string, sel: string): boolean {
  if (sel === '.fb-list') return html.includes('class="fb-list"')
  if (sel === '[data-feedback-new]') return html.includes('data-feedback-new')
  if (sel === '[data-feedback-filter]') return html.includes('data-feedback-filter')
  if (sel === '[data-feedback-drawer]') return html.includes('data-feedback-drawer')
  if (sel === '[data-feedback-error]') return html.includes('data-feedback-error')
  if (sel === '[data-feedback-title]') return html.includes('data-feedback-title')
  if (sel === '[data-feedback-note]') return html.includes('data-feedback-note')
  if (sel === '[data-feedback-severity]') return html.includes('data-feedback-severity')
  if (sel === '[data-badge="feedback"]') return html.includes('data-badge="feedback"')
  return false
}

function sliceInner(html: string, sel: string): string {
  if (sel === '.fb-list') {
    const match = /<ul class="fb-list"[^>]*>([\s\S]*?)<\/ul>/.exec(html)
    return match?.[1] ?? ''
  }
  if (sel === '[data-feedback-new]') {
    const match = /<span data-feedback-new>([\s\S]*?)<\/span>/.exec(html)
    return match?.[1] ?? ''
  }
  if (sel === '[data-badge="feedback"]') {
    const match = /data-badge="feedback">([\s\S]*?)<\/span>/.exec(html)
    return match?.[1] ?? ''
  }
  return ''
}

function selectedOption(html: string): string {
  const match = /<option value="([^"]+)" selected>/.exec(html)
  return match?.[1] || 'new'
}

function el(): TestEl {
  const virtual = new Map<string, TestEl>()
  const node: TestEl = {
    className: '',
    hidden: false,
    innerHTML: '',
    attrs: {},
    children: [],
    value: '',
    virtual,
    setAttribute(name, value) {
      node.attrs[name] = value
    },
    getAttribute(name) {
      return node.attrs[name] ?? null
    },
    removeAttribute(name) {
      delete node.attrs[name]
    },
    insertAdjacentHTML(_position, html) {
      node.innerHTML += html
    },
    appendChild(child) {
      node.children.push(child)
    },
    querySelector(sel) {
      if (sel === '[data-nav="feedback"]' && node.innerHTML.includes('data-nav="feedback"')) return node
      const child = node.children.find((item) => item.matches(sel))
      if (child) return child
      const known = virtual.get(sel)
      if (known) return known
      if (htmlHas(node.innerHTML, sel)) {
        const created = el()
        created.innerHTML = sliceInner(node.innerHTML, sel)
        if (sel === '[data-feedback-filter]') created.value = selectedOption(node.innerHTML)
        virtual.set(sel, created)
        return created
      }
      for (const item of node.children) {
        const found = item.querySelector(sel)
        if (found) return found
      }
      for (const item of virtual.values()) {
        const found = item.querySelector(sel)
        if (found) return found
      }
      return null
    },
    querySelectorAll() {
      return []
    },
    matches(sel) {
      if (sel === '[data-page="feedback"]') return node.attrs['data-page'] === 'feedback'
      return false
    },
    listeners: [] as Array<{ type?: string; fn?: (event: unknown) => void }>,
    addEventListener(type?: string, fn?: (event: unknown) => void) {
      node.listeners.push({ type, fn })
    }
  }
  return node
}

function host(): { doc: FeedbackHost; nav: FeedbackEl; main: FeedbackEl } {
  const nav = el()
  const main = el()
  const doc: FeedbackHost = {
    querySelector(sel) {
      if (sel === '#rail-nav') return nav
      if (sel === '.main') return main
      if (sel === '[data-nav="feedback"]') return nav.querySelector(sel)
      if (sel === '[data-page="feedback"]') return main.querySelector(sel)
      return null
    },
    createElement() {
      return el()
    }
  }
  return { doc, nav, main }
}

function fetchJson(status: number, body: unknown) {
  return async () => ({ ok: status >= 200 && status < 300, status, json: async () => body })
}

describe('feedback client page', () => {
  it('builds a validate body from the title and note, and a reject body from the note', () => {
    expect(feedbackDecisionBody(true, 2, ' Overlay freeze ', ' seen once ')).toEqual({
      action: 'validate',
      severity: 2,
      title: 'Overlay freeze',
      note: 'seen once'
    })
    expect(feedbackDecisionBody(false, 2, 'unused', ' not a bug ')).toEqual({
      action: 'reject',
      note: 'not a bug'
    })
    expect(feedbackDecisionBody(true, 9, '', '   ')).toEqual({
      action: 'validate',
      severity: 2,
      title: null,
      note: null
    })
  })

  it('adds no nav when the inbox refuses the reader', async () => {
    const { doc, nav, main } = host()
    await mountFeedbackInbox(doc, fetchJson(403, { ok: false, code: 'not-owner' }))
    expect(nav.innerHTML).not.toContain('data-nav="feedback"')
    expect(main.children).toHaveLength(0)
  })

  it('mounts the inbox and the new badge for the owner', async () => {
    const seen: string[] = []
    const prior = (globalThis as { route?: () => void }).route
    ;(globalThis as { route?: () => void }).route = () => seen.push('route')
    const { doc, nav, main } = host()
    try {
    await mountFeedbackInbox(
      doc,
      fetchJson(200, {
        ok: true,
        status: 'new',
        newCount: 4,
        reports: [
          {
            id: ID,
            kind: 'bug',
            appVersion: '2.20.0',
            platform: 'win32',
            arch: 'x64',
            osVersion: '10.0',
            receivedAt: 1,
            status: 'new',
            severity: null,
            title: null
          }
        ]
      })
    )
    expect(nav.innerHTML).toContain('data-nav="feedback"')
    expect(nav.innerHTML).toContain('data-badge="feedback"')
    expect(nav.innerHTML).toContain('>4<')
    expect(main.children).toHaveLength(1)
    const section = main.children[0]
    expect(section?.hidden).toBe(true)
    expect(section?.innerHTML).toContain('data-feedback-filter')
    expect(section?.innerHTML).not.toContain('data-feedback-validate')
    expect(section?.innerHTML.toLowerCase()).not.toContain('create ticket')
    expect(section?.innerHTML).not.toContain(ID.slice(0, 8) === '' ? 'no' : 'sk-')
    const listeners = (section as { listeners?: Array<{ type?: string }> } | undefined)?.listeners ?? []
    expect(listeners.some((listener) => listener.type === 'change')).toBe(true)
    expect(seen).toEqual(['route'])
    } finally {
      if (prior) (globalThis as { route?: () => void }).route = prior
      else delete (globalThis as { route?: () => void }).route
    }
  })

  it('updates the row status and the badge after validate', async () => {
    const { nav, section } = await ownerInbox()
    const drawer = section.querySelector('[data-feedback-drawer]') as TestEl
    drawer.innerHTML =
      '<p>kept-open</p><input data-feedback-title><input data-feedback-note><select data-feedback-severity>'
    ;(section.querySelector('[data-feedback-title]') as TestEl).value = ' Overlay freeze '
    ;(section.querySelector('[data-feedback-note]') as TestEl).value = ' seen once '
    ;(section.querySelector('[data-feedback-severity]') as TestEl).value = '3'
    ;(section.querySelector('[data-feedback-filter]') as TestEl).value = 'validated'
    const error = section.querySelector('[data-feedback-error]')
    if (error) error.innerHTML = 'old'
    const net = installFetch((call) => {
      if (call.url.includes('/session')) return {}
      if (call.url.includes('/decision')) return { ok: true, status: 'validated', severity: 3 }
      if (call.url.includes('/v1/admin/feedback.json')) {
        return { ok: true, status: 'validated', newCount: 0, reports: [report('validated')] }
      }
      return {}
    })
    try {
      await clickValidate(section)
      const list = section.querySelector('.fb-list')
      expect(list?.innerHTML).toContain('>validated<')
      expect(list?.innerHTML).toContain(`data-feedback-open="${ID}"`)
      expect((list?.innerHTML ?? '').toLowerCase()).not.toContain('create ticket')
      expect(section.innerHTML.toLowerCase()).not.toContain('create ticket')
      expect(section.querySelector('[data-feedback-new]')?.innerHTML).toBe('0')
      expect(nav.querySelector('[data-badge="feedback"]')?.innerHTML).toBe('')
      expect(section.querySelector('[data-feedback-error]')?.innerHTML ?? 'missing').toBe('')
      expect(drawer.innerHTML).toContain('kept-open')
      expect(section.getAttribute('data-open-id')).toBe(ID)
      const decision = net.calls.find((call) => call.url.includes('/decision'))
      expect(decision?.method).toBe('POST')
      expect(JSON.parse(decision?.body ?? '{}')).toEqual({
        action: 'validate',
        severity: 3,
        title: 'Overlay freeze',
        note: 'seen once'
      })
      expect(net.calls.some((call) => call.url === '/v1/admin/feedback.json?status=validated')).toBe(true)
    } finally {
      net.restore()
    }
  })

  it('clears the drawer when the decided report leaves the filtered list', async () => {
    const { section } = await ownerInbox(2)
    const drawer = section.querySelector('[data-feedback-drawer]') as TestEl
    drawer.innerHTML = 'open-marker'
    const net = installFetch((call) => {
      if (call.url.includes('/session')) return {}
      if (call.url.includes('/decision')) return { ok: true, status: 'rejected' }
      if (call.url.includes('/v1/admin/feedback.json')) {
        return { ok: true, status: 'new', newCount: 1, reports: [] }
      }
      return {}
    })
    try {
      await clickValidate(section)
      expect(drawer.innerHTML).toBe('')
      expect(section.getAttribute('data-open-id')).toBeNull()
      expect(section.querySelector('[data-feedback-new]')?.innerHTML).toBe('1')
      expect(section.querySelector('.fb-list')?.innerHTML ?? 'kept').toBe('')
    } finally {
      net.restore()
    }
  })

  it('leaves the drawer in place and shows the error when validate is refused', async () => {
    const { section } = await ownerInbox()
    const drawer = section.querySelector('[data-feedback-drawer]') as TestEl
    drawer.innerHTML = 'stay-open'
    const net = installFetch((call) => {
      if (call.url.includes('/session')) return {}
      if (call.url.includes('/decision')) return { ok: false, error: 'not <owner>' }
      return { ok: false, error: 'should-not-list' }
    })
    try {
      await clickValidate(section)
      expect(drawer.innerHTML).toBe('stay-open')
      expect(section.getAttribute('data-open-id')).toBe(ID)
      expect(section.querySelector('[data-feedback-error]')?.innerHTML).toBe('not &lt;owner&gt;')
      expect(net.calls.some((call) => call.url.includes('feedback.json'))).toBe(false)
      expect(section.querySelector('.fb-list')?.innerHTML).toContain('>new<')
      expect(section.innerHTML.toLowerCase()).not.toContain('create ticket')
    } finally {
      net.restore()
    }
  })

  it('shows a fixed error when the refusal has no error string', async () => {
    const { section } = await ownerInbox()
    const drawer = section.querySelector('[data-feedback-drawer]') as TestEl
    drawer.innerHTML = 'stay-open'
    const net = installFetch((call) => {
      if (call.url.includes('/session')) return {}
      if (call.url.includes('/decision')) return { ok: false }
      return {}
    })
    try {
      await clickValidate(section)
      expect(drawer.innerHTML).toBe('stay-open')
      expect(section.querySelector('[data-feedback-error]')?.innerHTML).toBe('Decision failed')
    } finally {
      net.restore()
    }
  })

  it('leaves the drawer in place when the refreshed list is refused', async () => {
    const { section } = await ownerInbox()
    const drawer = section.querySelector('[data-feedback-drawer]') as TestEl
    drawer.innerHTML = 'stay-open'
    const net = installFetch((call) => {
      if (call.url.includes('/session')) return {}
      if (call.url.includes('/decision')) return { ok: true, status: 'validated' }
      if (call.url.includes('/v1/admin/feedback.json')) return { ok: false, error: 'feedback failed' }
      return {}
    })
    try {
      await clickValidate(section)
      expect(drawer.innerHTML).toBe('stay-open')
      expect(section.getAttribute('data-open-id')).toBe(ID)
      expect(section.querySelector('[data-feedback-error]')?.innerHTML).toBe('feedback failed')
      expect(section.querySelector('.fb-list')?.innerHTML).toContain('>new<')
    } finally {
      net.restore()
    }
  })
})

function report(status: string) {
  return {
    id: ID,
    kind: 'bug',
    appVersion: '2.20.0',
    platform: 'win32',
    arch: 'x64',
    osVersion: '10.0',
    receivedAt: 1,
    status,
    severity: null,
    title: null
  }
}

interface FetchCall {
  url: string
  method: string
  body: string | null
}

function installFetch(route: (call: FetchCall) => unknown): { calls: FetchCall[]; restore: () => void } {
  const calls: FetchCall[] = []
  const prior = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const call = {
      url: String(input),
      method: init?.method ?? 'GET',
      body: typeof init?.body === 'string' ? init.body : null
    }
    calls.push(call)
    const text = JSON.stringify(route(call) ?? {})
    return { ok: true, status: 200, headers: { get: () => null }, text: async () => text }
  }) as unknown as typeof fetch
  return {
    calls,
    restore() {
      globalThis.fetch = prior
    }
  }
}

function validateTarget(): { closest(sel: string): { getAttribute(name: string): string | null } | null } {
  return {
    closest(sel: string) {
      if (sel.includes('data-feedback-validate')) {
        return { getAttribute: (name: string) => (name === 'data-feedback-validate' ? '' : null) }
      }
      return null
    }
  }
}

async function clickValidate(section: TestEl): Promise<void> {
  const listener = section.listeners.find((item) => item.type === 'click')
  await listener?.fn?.({ target: validateTarget() })
  await new Promise((resolve) => setTimeout(resolve, 0))
}

async function ownerInbox(newCount = 1): Promise<{ nav: FeedbackEl; section: TestEl }> {
  const box = host()
  await mountFeedbackInbox(
    box.doc,
    fetchJson(200, { ok: true, status: 'new', newCount, reports: [report('new')] })
  )
  const section = box.main.children[0] as TestEl
  section.setAttribute('data-open-id', ID)
  return { nav: box.nav, section }
}
