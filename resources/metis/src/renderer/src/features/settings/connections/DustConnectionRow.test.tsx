/**
 * The Dust connection row, driven without a DOM: hook slots persist across view() calls and effects do not run.
 * Sign-in still updates because the row subscribes to its flow while it is created.
 */
import { isValidElement, type ReactElement, type ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, PublicSettingsSchema, type DustAgent, type PublicSettings } from '@shared/ipc'
import { DustConnectionRow } from './DustConnectionRow'

const hooks = vi.hoisted(() => ({
  slots: new Map<number, { current: unknown }>(),
  next: 0,
  confirm: (async () => true) as (input: { title: string }) => Promise<boolean>
}))

vi.mock('react', async (importOriginal) => {
  const react = await importOriginal<typeof import('react')>()
  const slot = <T,>(init: () => T): { current: T } => {
    const key = hooks.next++
    if (!hooks.slots.has(key)) hooks.slots.set(key, { current: init() })
    return hooks.slots.get(key) as { current: T }
  }
  return {
    ...react,
    useEffect: () => {},
    useContext: () => hooks.confirm,
    useLayoutEffect: () => {},
    useId: () => `id${hooks.next++}`,
    useRef: (init: unknown) => slot(() => init),
    useState: (init: unknown) => {
      const s = slot(() => (typeof init === 'function' ? (init as () => unknown)() : init))
      return [
        s.current,
        (next: unknown) => {
          s.current = typeof next === 'function' ? (next as (prev: unknown) => unknown)(s.current) : next
        }
      ]
    }
  }
})

type Props = Record<string, unknown>
type El = ReactElement<Props>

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

function settings(overrides: Partial<PublicSettings> = {}): PublicSettings {
  return PublicSettingsSchema.parse({
    ...DEFAULT_SETTINGS,
    hasApiKey: false,
    providerReady: false,
    visionReady: false,
    hasKeys: {},
    hasEncryption: true,
    resolvedMeetingsFolder: '',
    ...overrides
  })
}

const AGENTS: DustAgent[] = [
  { sId: 'agent-north', name: 'North', description: 'Answers questions' },
  { sId: 'agent-fjord', name: 'Fjord', description: 'Second agent' }
]

type Toto = Record<string, ReturnType<typeof vi.fn>>
let toto: Toto

function mount(props: {
  settings: PublicSettings
  patch?: ReturnType<typeof vi.fn>
  clearKey?: ReturnType<typeof vi.fn>
}) {
  hooks.slots.clear()
  const patch = props.patch ?? vi.fn(async () => {})
  const clearKey = props.clearKey ?? vi.fn(async () => {})
  const refresh = vi.fn(async () => {})
  const view = (): { all: El[]; text: string } => {
    hooks.next = 0
    const tree = DustConnectionRow({ settings: props.settings, patch, clearKey, refresh })
    return { all: elements(tree), text: textOf(tree) }
  }
  const button = (label: RegExp): El => {
    const found = view().all.find((el) => el.type === 'button' && label.test(textOf(el.props.children)))
    if (!found) throw new Error(`no button matching ${label}; text=${view().text}`)
    return found
  }
  return { view, button, patch, clearKey, refresh }
}

async function settle(): Promise<void> {
  await vi.advanceTimersByTimeAsync(0)
}

beforeEach(() => {
  vi.useFakeTimers()
  toto = {
    dustInstallCli: vi.fn(async () => ({ ok: true })),
    dustLoginBegin: vi.fn(async () => ({
      ok: true,
      userCode: 'ABCD-1234',
      verificationUri: 'https://signin.example/device',
      intervalSec: 5,
      expiresInSec: 300
    })),
    dustLoginPoll: vi.fn(async () => ({ status: 'pending' })),
    dustLoginPickWorkspace: vi.fn(async () => ({ ok: true })),
    dustLoginCancel: vi.fn(async () => {}),
    dustListAgents: vi.fn(async () => ({ ok: true, agents: AGENTS }))
  }
  vi.stubGlobal('window', { toto, navigator: { platform: 'MacIntel' } })
  hooks.confirm = async () => true
})

afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('DustConnectionRow sign-in', () => {
  it('starts with one button and shows the confirmation code', async () => {
    const row = mount({ settings: settings() })
    expect(row.view().text).toMatch(/Sign in to Dust/)
    row.button(/Sign in to Dust/).props.onClick?.({} as never)
    await settle()
    expect(toto.dustInstallCli).toHaveBeenCalledTimes(1)
    expect(toto.dustLoginBegin).toHaveBeenCalledTimes(1)
    expect(row.view().text).toContain('ABCD-1234')
    expect(row.view().text).toMatch(/Finish signing in to Dust in your browser/)
  })

  it('shows the same sign-in button on Windows', async () => {
    vi.stubGlobal('window', { toto, navigator: { platform: 'Win32' } })
    const row = mount({ settings: settings() })
    expect(row.view().text).toMatch(/Sign in to Dust/)
    expect(row.view().all.some((el) => el.type === 'input')).toBe(false)
  })

  it('cancel tells main to drop the sign-in and returns to the button', async () => {
    const row = mount({ settings: settings() })
    row.button(/Sign in to Dust/).props.onClick?.({} as never)
    await settle()
    row.button(/Cancel/).props.onClick?.({} as never)
    await settle()
    expect(toto.dustLoginCancel).toHaveBeenCalled()
    expect(row.view().text).toMatch(/Sign in to Dust/)
  })

  it('asks which workspace to use when several come back', async () => {
    toto.dustLoginPoll.mockResolvedValue({
      status: 'ok',
      workspaces: [
        { sId: 'ws-north', name: 'Northwind' },
        { sId: 'ws-fjord', name: 'Fjord' }
      ]
    })
    const row = mount({ settings: settings({ provider: 'cloudflare' }) })
    row.button(/Sign in to Dust/).props.onClick?.({} as never)
    await settle()
    await vi.advanceTimersByTimeAsync(5000)
    expect(row.view().text).toMatch(/Which Dust workspace/)
    row.button(/Fjord/).props.onClick?.({} as never)
    await settle()
    expect(toto.dustLoginPickWorkspace).toHaveBeenCalledWith('ws-fjord')
    expect(row.patch).toHaveBeenCalledWith({ provider: 'dust' })
    expect(row.refresh).toHaveBeenCalled()
  })

  it('does not rewrite the provider when Dust is already the saved provider', async () => {
    toto.dustLoginPoll.mockResolvedValue({
      status: 'ok',
      workspaces: [{ sId: 'ws-north', name: 'Northwind' }]
    })
    const row = mount({ settings: settings() })
    row.button(/Sign in to Dust/).props.onClick?.({} as never)
    await settle()
    await vi.advanceTimersByTimeAsync(5000)
    expect(toto.dustLoginPickWorkspace).toHaveBeenCalledWith('ws-north')
    expect(row.patch).not.toHaveBeenCalledWith({ provider: 'dust' })
    expect(row.refresh).toHaveBeenCalled()
  })

  it('does not switch provider when Dust is no longer allowed', async () => {
    toto.dustLoginPoll.mockResolvedValue({
      status: 'ok',
      workspaces: [{ sId: 'ws-north', name: 'Northwind' }]
    })
    const current = settings()
    const row = mount({ settings: current })
    row.button(/Sign in to Dust/).props.onClick?.({} as never)
    await settle()
    current.allowedProviders = ['anthropic']
    await vi.advanceTimersByTimeAsync(5000)
    expect(toto.dustLoginPickWorkspace).toHaveBeenCalledWith('ws-north')
    expect(row.patch).not.toHaveBeenCalledWith({ provider: 'dust' })
    expect(row.refresh).toHaveBeenCalled()
  })

  it('does not switch provider when the organisation locks it', async () => {
    toto.dustLoginPoll.mockResolvedValue({
      status: 'ok',
      workspaces: [{ sId: 'ws-north', name: 'Northwind' }]
    })
    const row = mount({
      settings: settings({ managedKeys: ['provider'], provider: 'cloudflare' })
    })
    row.button(/Sign in to Dust/).props.onClick?.({} as never)
    await settle()
    await vi.advanceTimersByTimeAsync(5000)
    expect(toto.dustLoginPickWorkspace).toHaveBeenCalledWith('ws-north')
    expect(row.patch).not.toHaveBeenCalledWith({ provider: 'dust' })
    expect(row.refresh).toHaveBeenCalled()
  })

  it('picks the only workspace without asking', async () => {
    toto.dustLoginPoll.mockResolvedValue({
      status: 'ok',
      workspaces: [{ sId: 'ws-north', name: 'Northwind' }]
    })
    const row = mount({ settings: settings() })
    row.button(/Sign in to Dust/).props.onClick?.({} as never)
    await settle()
    await vi.advanceTimersByTimeAsync(5000)
    expect(toto.dustLoginPickWorkspace).toHaveBeenCalledWith('ws-north')
    expect(row.view().text).not.toMatch(/Which Dust workspace/)
  })

  it('turns a network failure into a sentence that says what to do', async () => {
    toto.dustLoginBegin.mockResolvedValue({ ok: false, error: 'HTTP 503' })
    const row = mount({ settings: settings() })
    row.button(/Sign in to Dust/).props.onClick?.({} as never)
    await settle()
    expect(row.view().text).toMatch(/Check your connection and try again/)
    expect(row.view().text).not.toMatch(/HTTP 503/)
  })

  it('turns a rejected sign-in call into a retry', async () => {
    toto.dustLoginBegin.mockRejectedValue(new Error('ECONNRESET'))
    const row = mount({ settings: settings() })
    row.button(/Sign in to Dust/).props.onClick?.({} as never)
    await settle()
    expect(row.view().text).toMatch(/try again/i)
    expect(row.view().text).not.toContain('ECONNRESET')
  })

  it('times out a sign-in that sits past the device-code expiry', async () => {
    toto.dustLoginBegin.mockResolvedValue({
      ok: true,
      userCode: 'ABCD-1234',
      verificationUri: null,
      intervalSec: 5,
      expiresInSec: 1
    })
    const row = mount({ settings: settings() })
    row.button(/Sign in to Dust/).props.onClick?.({} as never)
    await settle()
    await vi.advanceTimersByTimeAsync(5000)
    expect(row.view().text).toMatch(/timed out/i)
    expect(row.view().text).toMatch(/Try again/)
  })

  it('says what to do when the account has no workspace', async () => {
    toto.dustLoginPoll.mockResolvedValue({ status: 'ok', workspaces: [] })
    const row = mount({ settings: settings() })
    row.button(/Sign in to Dust/).props.onClick?.({} as never)
    await settle()
    await vi.advanceTimersByTimeAsync(5000)
    expect(row.view().text).toMatch(/no workspace/i)
    expect(toto.dustLoginPickWorkspace).not.toHaveBeenCalled()
  })

  it('ignores a poll that lands after cancel', async () => {
    let release: (value: { status: string; workspaces: { sId: string; name: string }[] }) => void = () => {}
    toto.dustLoginPoll.mockReturnValue(
      new Promise((resolve) => {
        release = resolve
      })
    )
    const row = mount({ settings: settings() })
    row.button(/Sign in to Dust/).props.onClick?.({} as never)
    await settle()
    await vi.advanceTimersByTimeAsync(5000)
    row.button(/Cancel/).props.onClick?.({} as never)
    release({ status: 'ok', workspaces: [{ sId: 'ws-north', name: 'Northwind' }] })
    await settle()
    expect(toto.dustLoginPickWorkspace).not.toHaveBeenCalled()
    expect(row.view().text).toMatch(/Sign in to Dust/)
  })
})

describe('DustConnectionRow when already connected', () => {
  const connected = settings({
    hasKeys: { dust: true },
    dustWorkspaceId: 'ws-north',
    providerModels: { dust: 'agent-north' },
    provider: 'dust'
  })

  it('shows status and signs out only after confirmation, key last', async () => {
    const order: string[] = []
    const row = mount({
      settings: connected,
      patch: vi.fn(async () => {
        order.push('patch')
      }),
      clearKey: vi.fn(async () => {
        order.push('clear')
      })
    })
    expect(row.view().text).toMatch(/Connected/)
    hooks.confirm = async () => false
    row.button(/Sign out/).props.onClick?.({} as never)
    await settle()
    expect(row.clearKey).not.toHaveBeenCalled()
    hooks.confirm = async () => true
    row.button(/Sign out/).props.onClick?.({} as never)
    await settle()
    expect(order).toEqual(['patch', 'clear'])
    expect(row.clearKey).toHaveBeenCalledWith('dust')
  })

  it('loads agents again when a sign-out does not save and the first list was still in flight', async () => {
    let release: (value: { ok: true; agents: DustAgent[] }) => void = () => {}
    toto.dustListAgents.mockReturnValue(
      new Promise((resolve) => {
        release = resolve
      })
    )
    const row = mount({
      settings: connected,
      patch: vi.fn(async () => {
        throw new Error('disk full')
      })
    })
    row.view()
    row.button(/Sign out/).props.onClick?.({} as never)
    await settle()
    release({ ok: true, agents: AGENTS })
    await settle()
    row.view()
    await settle()
    const picker = row.view().all.find((el) => typeof el.type === 'function' && el.props.label === 'Agent')
    expect(picker?.props.agents).toEqual(AGENTS)
    expect(row.clearKey).not.toHaveBeenCalled()
  })

  it('keeps the connection when the settings write fails', async () => {
    const row = mount({
      settings: connected,
      patch: vi.fn(async () => {
        throw new Error('disk full')
      })
    })
    row.button(/Sign out/).props.onClick?.({} as never)
    await settle()
    expect(row.view().text).toMatch(/unchanged/i)
    expect(row.clearKey).not.toHaveBeenCalled()
    expect(row.view().text).not.toContain('disk full')
  })

  it('loads agents and saves the one the person picks', async () => {
    const row = mount({ settings: connected })
    row.view()
    await settle()
    expect(toto.dustListAgents).toHaveBeenCalled()
    const picker = row.view().all.find((el) => typeof el.type === 'function' && el.props.label === 'Agent')
    expect(picker).toBeTruthy()
    ;(picker?.props.onSelect as (id: string) => void)('agent-fjord')
    expect(row.patch).toHaveBeenCalledWith({
      providerModels: { ...connected.providerModels, dust: 'agent-fjord' }
    })
  })

  it('does not apply an agent list that arrives after sign-out', async () => {
    let release: (value: { ok: true; agents: DustAgent[] }) => void = () => {}
    toto.dustListAgents.mockReturnValue(
      new Promise((resolve) => {
        release = resolve
      })
    )
    const row = mount({ settings: connected })
    await settle()
    row.button(/Sign out/).props.onClick?.({} as never)
    await settle()
    release({ ok: true, agents: AGENTS })
    await settle()
    const shown = row.view()
    expect(shown.text).not.toMatch(/North/)
    const picker = shown.all.find((el) => typeof el.type === 'function' && el.props.label === 'Agent')
    expect(picker?.props.agents ?? null).toBeNull()
  })

  it('shows the load error when agents cannot be listed', async () => {
    toto.dustListAgents.mockResolvedValue({
      ok: false,
      error: 'Could not load your agents. Check the key + workspace, then retry.'
    })
    const row = mount({ settings: connected })
    row.view()
    await settle()
    expect(row.view().text).toMatch(/retry/i)
  })

  it('does not offer sign-in when the organisation blocks Dust', () => {
    const row = mount({ settings: settings({ allowedProviders: ['anthropic'] }) })
    expect(row.view().text).toMatch(/allow Dust/i)
    expect(row.view().all.filter((el) => el.type === 'button')).toHaveLength(0)
  })
})
