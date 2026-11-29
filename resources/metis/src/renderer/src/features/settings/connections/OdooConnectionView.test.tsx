import { isValidElement, type ReactElement, type ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { OdooConnectionView, odooDraftReady, type OdooConnectionDraft } from './OdooConnectionView'

type El = ReactElement<Record<string, unknown>>

function elements(node: ReactNode, out: El[] = []): El[] {
  if (Array.isArray(node)) node.forEach((child) => elements(child, out))
  else if (isValidElement(node)) {
    out.push(node as El)
    elements((node as El).props.children, out)
  }
  return out
}

function textOf(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (isValidElement(node)) return textOf((node as El).props.children)
  return ''
}

function flat(node: ReactNode): string {
  return textOf(node).replace(/\s+/g, ' ').trim()
}

const draft: OdooConnectionDraft = { baseUrl: '', database: '', login: '', credential: '' }

function view(overrides: Partial<Parameters<typeof OdooConnectionView>[0]> = {}) {
  return OdooConnectionView({
    status: { connected: false },
    phase: { phase: 'idle', message: null },
    draft,
    onDraft: vi.fn(),
    onTest: vi.fn(),
    onConnect: vi.fn(),
    onDisconnect: vi.fn(),
    ...overrides
  })
}

describe('Odoo connection view', () => {
  it('asks for the server fields, keeps the credential in a password box, and does not animate', () => {
    expect(odooDraftReady(draft)).toBe(false)
    expect(
      odooDraftReady({
        ...draft,
        baseUrl: ' https://mycompany.example.com ',
        database: 'db',
        login: 'a',
        credential: 'k'
      })
    ).toBe(true)
    const node = view()
    const all = elements(node)
    const labels = all.filter((el) => el.type === 'label').map((el) => flat(el.props.children))
    expect(labels).toEqual(expect.arrayContaining(['Server URL', 'Database', 'Login', 'Password or API key']))
    const password = all.find((el) => el.type === 'input' && el.props.type === 'password')
    expect(password?.props.autoComplete).toBe('off')
    expect(textOf(node)).toContain('A change waits until you confirm it.')
    expect(textOf(view())).not.toContain('when you ask')
    const classNames = all.map((el) => String(el.props.className ?? '')).join(' ')
    expect(classNames).not.toMatch(/animate-|transition/)
    expect(textOf(node)).not.toMatch(/darwin|win32/)
    const test = all.find((el) => el.type === 'button' && flat(el.props.children) === 'Test')
    expect(test?.props.disabled).toBe(true)
  })

  it('shows the connected host and login and not a credential that is no longer in the form', () => {
    const node = view({
      status: { connected: true, host: 'mycompany.example.com', database: 'mycompany', login: 'demo', uid: 7 },
      draft
    })
    const text = textOf(node)
    expect(text).toContain('demo')
    expect(text).toContain('mycompany.example.com')
    expect(text).not.toContain('super-secret-odoo-key')
    const all = elements(node)
    expect(all.some((el) => el.type === 'button' && flat(el.props.children) === 'Disconnect')).toBe(true)
    expect(all.some((el) => el.props.role === 'status')).toBe(true)
    const hidden = view({
      status: { connected: true, host: 'mycompany.example.com', database: '', login: '', uid: 7 },
      draft
    })
    const hiddenText = textOf(hidden)
    expect(hiddenText).toContain('Connected at mycompany.example.com')
    expect(hiddenText).not.toContain('Connected as')
  })

  it('puts a failure in an alert and keeps the buttons disabled while a test is running', () => {
    const node = view({
      phase: { phase: 'error', message: 'The server rejected the credential.' },
      draft: { baseUrl: 'https://mycompany.example.com', database: 'db', login: 'demo', credential: 'secret' }
    })
    const all = elements(node)
    const alert = all.find((el) => el.props.role === 'alert')
    expect(flat(alert?.props.children)).toBe('The server rejected the credential.')
    const retry = all.find((el) => el.type === 'button' && flat(el.props.children) === 'Connect')
    expect(retry?.props.disabled).toBe(false)
    const running = view({
      phase: { phase: 'testing', message: null },
      draft: { baseUrl: 'https://mycompany.example.com', database: 'db', login: 'demo', credential: 'secret' }
    })
    const busy = elements(running).find((el) => el.type === 'button' && flat(el.props.children) === 'Connect')
    expect(busy?.props.disabled).toBe(true)
  })

  it('locks the fields while a test or a connect is in flight', () => {
    const ready = {
      baseUrl: 'https://mycompany.example.com',
      database: 'db',
      login: 'demo',
      credential: 'secret'
    }
    for (const phase of ['testing', 'connecting'] as const) {
      const inputs = elements(view({ phase: { phase, message: null }, draft: ready })).filter(
        (el) => el.type === 'input'
      )
      expect(inputs).toHaveLength(4)
      expect(inputs.every((el) => el.props.disabled === true)).toBe(true)
    }
    const idle = elements(view({ draft: ready })).filter((el) => el.type === 'input')
    expect(idle.every((el) => el.props.disabled !== true)).toBe(true)
    const errored = elements(
      view({ phase: { phase: 'error', message: 'The server rejected the credential.' }, draft: ready })
    ).filter((el) => el.type === 'input')
    expect(errored.every((el) => el.props.disabled !== true)).toBe(true)
  })
})
