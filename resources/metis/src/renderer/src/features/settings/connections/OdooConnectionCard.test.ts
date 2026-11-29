import { describe, expect, it } from 'vitest'
import type { OdooPublicStatus } from '@shared/odoo-mcp'
import { createOdooConnectionActions } from './OdooConnectionCard'
import type { OdooConnectionDraft, OdooConnectionPhase } from './OdooConnectionView'

const sent: OdooConnectionDraft = {
  baseUrl: 'https://mycompany.example.com',
  database: 'db',
  login: 'demo',
  credential: 'secret'
}

type TestResult = { ok: true; uid: number } | { ok: false; error?: { message?: string } }
type ConnectResult =
  | { ok: true; status: OdooPublicStatus }
  | { ok: false; error?: { message?: string } }

function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

function harness(api: {
  test?: (input: OdooConnectionDraft) => Promise<TestResult>
  connect?: (input: OdooConnectionDraft) => Promise<ConnectResult>
} = {}) {
  let draft = { ...sent }
  const phases: OdooConnectionPhase[] = []
  const statuses: OdooPublicStatus[] = []
  const actions = createOdooConnectionActions({
    getDraft: () => draft,
    setDraft: (next) => {
      draft = next
    },
    getPhase: () => phases.at(-1) ?? { phase: 'idle', message: null },
    setPhase: (phase) => {
      phases.push(phase)
    },
    setStatus: (status) => {
      statuses.push(status)
    },
    api: {
      test: api.test ?? (async () => ({ ok: true as const, uid: 7 })),
      connect: api.connect ?? (async () => ({ ok: false as const, error: { message: 'no' } })),
      disconnect: async () => ({ ok: true as const, status: { connected: false as const } })
    }
  })
  return {
    actions,
    phases,
    statuses,
    get draft() {
      return draft
    },
    set draft(next: OdooConnectionDraft) {
      draft = next
    }
  }
}

describe('Odoo connection card', () => {
  it('drops a test acceptance when the draft changes before the result', async () => {
    let resolveTest: (value: { ok: true; uid: number }) => void = () => undefined
    const pending = new Promise<{ ok: true; uid: number }>((resolve) => {
      resolveTest = resolve
    })
    const box = harness({ test: () => pending })
    box.actions.onTest()
    box.actions.onDraft({ ...sent, credential: 'changed-after-click' })
    resolveTest({ ok: true, uid: 7 })
    await pending
    await flush()
    expect(box.phases.some((phase) => phase.message === 'Credential accepted.')).toBe(false)
    expect(box.phases.at(-1)).toEqual({ phase: 'idle', message: null })
  })

  it('reports a test acceptance when the draft is still the one that was sent', async () => {
    const box = harness()
    box.actions.onTest()
    await flush()
    expect(box.phases.at(-1)).toEqual({ phase: 'tested', message: 'Credential accepted.' })
  })

  it('shows a test failure for the draft that was sent', async () => {
    const box = harness({
      test: async () => ({ ok: false, error: { message: 'The server rejected the credential.' } })
    })
    box.actions.onTest()
    await flush()
    expect(box.phases.at(-1)).toEqual({
      phase: 'error',
      message: 'The server rejected the credential.'
    })
  })

  it('connects the draft captured at the click', async () => {
    const seen: OdooConnectionDraft[] = []
    const box = harness({
      connect: (input) =>
        new Promise((resolve) => {
          setTimeout(() => {
            seen.push({ ...input })
            resolve({
              ok: true,
              status: {
                connected: true,
                host: 'mycompany.example.com',
                database: 'db',
                login: 'demo',
                uid: 7
              }
            })
          }, 0)
        })
    })
    box.actions.onConnect()
    box.draft = { ...sent, credential: 'typed-while-connecting' }
    await flush()
    await flush()
    expect(seen).toEqual([sent])
    expect(box.statuses.at(-1)).toEqual({
      connected: true,
      host: 'mycompany.example.com',
      database: 'db',
      login: 'demo',
      uid: 7
    })
    expect(box.draft).toEqual({ baseUrl: '', database: '', login: '', credential: '' })
  })
})
