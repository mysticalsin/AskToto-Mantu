/**
 * DustSetup results that land after the situation changed: an agent list for a workspace the user already left,
 * overlapping loads, a slow session probe that finishes after a successful Connect, and IPC calls that reject.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, PublicSettingsSchema, type DustAgent, type PublicSettings } from '@shared/ipc'
import { DUST_VALIDATE_FAILED_ERROR } from '@shared/dust-validate'
import { deferred, mountComponent, textOf, type El, type Mounted } from '../../test-helpers/hook-runtime'
import { AgentPicker } from './AgentPicker'
import { DustSetup } from './DustSetup'

vi.mock('react', async (original) =>
  (await import('../../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)

function makeSettings(overrides: Partial<PublicSettings> = {}): PublicSettings {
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

const AGENTS_A: DustAgent[] = [{ sId: 'agentA', name: 'Alpha', description: 'Workspace A' }]
const AGENTS_B: DustAgent[] = [{ sId: 'agentB', name: 'Beta', description: 'Workspace B' }]
// Feature 003 FR-005: a single workspace is used without asking, so a test that needs the picker offers two.
const TWO_WORKSPACES = [
  { sId: 'w1', name: 'Workspace One' },
  { sId: 'w2', name: 'Workspace Two' }
]
const connected = (ws: string): Partial<PublicSettings> => ({ dustWorkspaceId: ws, hasKeys: { dust: true } })
const disconnected: Partial<PublicSettings> = { dustWorkspaceId: '', hasKeys: {} }

type Toto = Record<string, ReturnType<typeof vi.fn>>
let toto: Toto

beforeEach(() => {
  toto = {
    testApiKey: vi.fn(async () => ({ ok: true })),
    dustListAgents: vi.fn(async () => ({ ok: true, agents: AGENTS_A })),
    dustProbeSession: vi.fn(async () => ({ ok: true })),
    dustImportCli: vi.fn(async () => ({ ok: true, workspaceId: 'wsA' })),
    dustInstallCli: vi.fn(async () => ({ ok: true })),
    dustLoginBegin: vi.fn(async () => ({
      ok: true,
      userCode: 'ABCD-1234',
      verificationUri: 'https://example.invalid/verify',
      intervalSec: 5,
      expiresInSec: 300
    })),
    dustLoginPoll: vi.fn(async () => ({ status: 'pending' })),
    dustLoginPickWorkspace: vi.fn(async () => ({ ok: true })),
    dustLoginCancel: vi.fn(async () => {})
  }
  vi.stubGlobal('window', { toto, navigator: { platform: 'MacIntel' } })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function mountCard(
  settings: PublicSettings,
  over: {
    saveKey?: () => Promise<void>
    recoverEncryptedProfile?: () => Promise<{ ok: boolean; canceled?: boolean }>
  } = {}
) {
  const patch = vi.fn(async (_p?: unknown) => {})
  const clearKey = vi.fn(async (_p?: unknown) => {})
  const m = mountComponent(
    DustSetup as never,
    {
      settings,
      patch,
      saveKey: over.saveKey ?? vi.fn(async () => {}),
      clearKey,
      recoverEncryptedProfile: over.recoverEncryptedProfile ?? vi.fn(async () => ({ ok: true })),
      active: false
    } as never
  ) as Mounted<never>
  return { m, patch, clearKey }
}
const button = (m: Mounted<never>, label: RegExp): El =>
  m.one((e) => e.type === 'button' && label.test(textOf(e.props.children)), `button ${label}`)
const basePicker = (m: Mounted<never>): El =>
  m.one((e) => e.type === AgentPicker && e.props.label === 'Base agent', 'base agent picker')
const keyInput = (m: Mounted<never>): El =>
  m.one((e) => e.type === 'input' && String(e.props.placeholder).startsWith('Paste your Dust API key'), 'key input')
const typeKey = async (m: Mounted<never>): Promise<void> => {
  button(m, /I already have an API key/).props.onClick()
  await m.settle()
  keyInput(m).props.onChange({ target: { value: 'sk-test' } })
  await m.settle()
}

describe('DustSetup agent list requests', () => {
  it('does not show workspace A agents after the user switched to workspace B', async () => {
    const listA = deferred<{ ok: boolean; agents: DustAgent[] }>()
    toto.dustListAgents.mockReturnValueOnce(listA.promise)
    const { m } = mountCard(makeSettings(connected('wsA')))
    await m.settle()
    expect(toto.dustListAgents).toHaveBeenCalledTimes(1)

    m.update({ settings: makeSettings(connected('wsB')) } as never)
    await m.settle()
    listA.resolve({ ok: true, agents: AGENTS_A })
    await m.settle()

    expect(basePicker(m).props.agents).toBeNull()
    expect(basePicker(m).props.loading).toBe(false)
  })

  it('keeps loading until the newest of two overlapping loads finishes, and shows that one', async () => {
    const first = deferred<{ ok: boolean; agents: DustAgent[] }>()
    const second = deferred<{ ok: boolean; agents: DustAgent[] }>()
    toto.dustListAgents.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    const { m } = mountCard(makeSettings(connected('wsA')))
    await m.settle()
    // A second load starts while the mount-time one is still pending (a Connect proving the session does this).
    button(m, /Load my agents/).props.onClick()
    await m.settle()
    expect(toto.dustListAgents).toHaveBeenCalledTimes(2)

    first.resolve({ ok: true, agents: AGENTS_A })
    await m.settle()
    expect(basePicker(m).props.loading).toBe(true)

    second.resolve({ ok: true, agents: AGENTS_B })
    await m.settle()
    expect(basePicker(m).props.loading).toBe(false)
    expect(basePicker(m).props.agents).toEqual(AGENTS_B)
  })
})

describe('DustSetup when an IPC rejects', () => {
  it('the automatic setup leaves the start with an error when the sign-in start rejects', async () => {
    toto.dustLoginBegin.mockRejectedValueOnce(new Error('ipc closed'))
    const { m } = mountCard(makeSettings(disconnected))
    button(m, /Set up Dust automatically/).props.onClick()
    await m.settle()

    expect(button(m, /Set up Dust automatically/).props.disabled).toBe(false)
    expect(m.text()).toMatch(/Could not/)
  })

  it('picking a workspace leaves "finishing" with an error when the call rejects', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    toto.dustLoginPoll.mockResolvedValueOnce({ status: 'ok', workspaces: TWO_WORKSPACES })
    toto.dustLoginPickWorkspace.mockRejectedValueOnce(new Error('ipc closed'))
    const { m } = mountCard(makeSettings(disconnected))
    button(m, /Set up Dust automatically/).props.onClick()
    await m.settle()
    await vi.advanceTimersByTimeAsync(5000)
    await m.settle()
    button(m, /Workspace One/).props.onClick()
    await m.settle()

    expect(button(m, /Set up Dust automatically/).props.disabled).toBe(false)
    expect(m.text()).toMatch(/Could not/)
    expect(toto.dustLoginPickWorkspace).toHaveBeenCalledWith('w1')
  })
})

describe('DustSetup connect runs that were superseded', () => {
  it('a connect check that finishes after Disconnect does not paint Connected again', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const list = deferred<{ ok: boolean; agents: DustAgent[] }>()
    toto.dustListAgents.mockReturnValueOnce(list.promise)
    toto.dustLoginPoll.mockResolvedValueOnce({ status: 'ok', workspaces: [{ sId: 'wsA', name: 'Workspace wsA' }] })
    const { m } = mountCard(makeSettings(disconnected))
    button(m, /Set up Dust automatically/).props.onClick()
    await m.settle()
    await vi.advanceTimersByTimeAsync(5000)
    await m.settle()
    m.update({ settings: makeSettings(connected('wsA')) } as never)
    await m.settle()

    button(m, /Disconnect/).props.onClick()
    await m.settle()
    list.resolve({ ok: true, agents: AGENTS_A })
    await m.settle()

    expect(m.text()).not.toContain('Connected.')
  })

  it('a Refresh that finishes after Disconnect does not paint Connected again', async () => {
    const test = deferred<{ ok: boolean }>()
    const { m } = mountCard(makeSettings(connected('wsA')))
    await m.settle()
    toto.testApiKey.mockReturnValueOnce(test.promise)
    button(m, /Refresh|Load my agents/).props.onClick()
    await m.settle()

    button(m, /Disconnect/).props.onClick()
    await m.settle()
    test.resolve({ ok: true })
    await m.settle()

    expect(m.text()).not.toContain('Connected.')
  })

  it('keeps automatic setup unavailable while sign-in is starting', async () => {
    const begin = deferred<{ ok: boolean }>()
    toto.dustLoginBegin.mockReturnValueOnce(begin.promise)
    const { m } = mountCard(makeSettings(disconnected))
    button(m, /Set up Dust automatically/).props.onClick()
    await m.settle()

    expect(button(m, /Starting sign-in/).props.disabled).toBe(true)
  })
})

describe('DustSetup manual key and Remove after Disconnect', () => {
  const keyAndWorkspace = makeSettings({ dustWorkspaceId: 'wsA' })

  it('a Save whose agent check finishes after Disconnect does not paint Connected', async () => {
    const list = deferred<{ ok: boolean; agents: DustAgent[] }>()
    toto.dustListAgents.mockReturnValueOnce(list.promise)
    const { m } = mountCard(keyAndWorkspace)
    await typeKey(m)
    button(m, /^\s*Save\s*$/).props.onClick()
    await m.settle()
    expect(toto.dustListAgents).toHaveBeenCalledTimes(1)
    m.update({ settings: makeSettings(connected('wsA')) } as never)
    await m.settle()

    button(m, /Disconnect/).props.onClick()
    await m.settle()
    list.resolve({ ok: true, agents: AGENTS_A })
    await m.settle()

    expect(m.text()).not.toContain('Connected.')
  })

  it('a Save whose key write finishes after Disconnect does not make Dust active again', async () => {
    const saved = deferred<void>()
    const { m, patch } = mountCard(keyAndWorkspace, { saveKey: () => saved.promise })
    await typeKey(m)
    button(m, /^\s*Save\s*$/).props.onClick()
    await m.settle()
    m.update({ settings: makeSettings(connected('wsA')) } as never)
    await m.settle()
    button(m, /Disconnect/).props.onClick()
    await m.settle()

    saved.resolve()
    await m.settle()

    expect(patch).not.toHaveBeenCalledWith({ provider: 'dust' })
  })

  it('a Refresh that finishes after Remove does not paint Connected', async () => {
    const test = deferred<{ ok: boolean }>()
    const { m } = mountCard(makeSettings(connected('wsA')))
    await m.settle()
    button(m, /I already have an API key/).props.onClick()
    await m.settle()
    toto.testApiKey.mockReturnValueOnce(test.promise)
    button(m, /Refresh|Load my agents/).props.onClick()
    await m.settle()

    button(m, /^\s*Remove\s*$/).props.onClick()
    await m.settle()
    test.resolve({ ok: true })
    await m.settle()

    expect(m.text()).not.toContain('Connected.')
  })
})

describe('DustSetup first connect into a workspace', () => {
  it('keeps the agent list a connect is loading when the settings update for that same workspace lands', async () => {
    const lists: Array<ReturnType<typeof deferred<{ ok: boolean; agents: DustAgent[] }>>> = []
    toto.dustListAgents.mockImplementation(() => {
      const d = deferred<{ ok: boolean; agents: DustAgent[] }>()
      lists.push(d)
      return d.promise
    })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    toto.dustLoginPoll.mockResolvedValueOnce({ status: 'ok', workspaces: [{ sId: 'wsA', name: 'Workspace wsA' }] })
    const { m } = mountCard(makeSettings(disconnected))
    button(m, /Set up Dust automatically/).props.onClick()
    await m.settle()
    await vi.advanceTimersByTimeAsync(5000)
    await m.settle()
    expect(lists).toHaveLength(1)

    m.update({ settings: makeSettings(connected('wsA')) } as never)
    await m.settle()
    for (const d of lists) d.resolve({ ok: true, agents: AGENTS_A })
    await m.settle()

    expect(basePicker(m).props.agents).toEqual(AGENTS_A)
    expect(basePicker(m).props.loading).toBe(false)
  })
})

describe('DustSetup sign-in phases when a newer run takes over', () => {
  it('a Refresh that takes over while Reconnect is starting gives Reconnect and Disconnect back', async () => {
    const begin = deferred<{ ok: boolean }>()
    toto.dustLoginBegin.mockReturnValueOnce(begin.promise)
    const { m } = mountCard(makeSettings(connected('wsA')))
    await m.settle()
    button(m, /Reconnect/).props.onClick()
    await m.settle()
    expect(button(m, /Reconnect/).props.disabled).toBe(true)

    button(m, /Refresh|Load my agents/).props.onClick()
    await m.settle()
    expect(button(m, /Reconnect/).props.disabled).toBe(false)
    expect(button(m, /Disconnect/).props.disabled).toBe(false)

    // The sign-in it replaced finishes starting afterwards and is dropped.
    begin.resolve({ ok: true })
    await m.settle()
    expect(button(m, /Reconnect/).props.disabled).toBe(false)
  })

  it('a Save that takes over while a picked workspace is finishing gives the setup buttons back', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    toto.dustLoginPoll.mockResolvedValueOnce({ status: 'ok', workspaces: TWO_WORKSPACES })
    const picked = deferred<{ ok: boolean }>()
    toto.dustLoginPickWorkspace.mockReturnValueOnce(picked.promise)
    const { m } = mountCard(makeSettings({ dustWorkspaceId: 'wsA' }))
    button(m, /Set up Dust automatically/).props.onClick()
    await m.settle()
    await vi.advanceTimersByTimeAsync(5000)
    await m.settle()
    button(m, /Workspace One/).props.onClick()
    await m.settle()

    await typeKey(m)
    button(m, /^\s*Save\s*$/).props.onClick()
    await m.settle()
    expect(m.byType('button').filter((e) => /Set up Dust automatically/.test(textOf(e.props.children)))).toHaveLength(1)
    expect(button(m, /Set up Dust automatically/).props.disabled).toBe(false)

    picked.resolve({ ok: true })
    await m.settle()
    expect(button(m, /Set up Dust automatically/).props.disabled).toBe(false)
  })
})

describe('DustSetup Disconnect and Remove finish what they committed', () => {
  it('a Refresh started during the Disconnect settings write does not paint Connected afterwards', async () => {
    const { m, patch, clearKey } = mountCard(makeSettings(connected('wsA')))
    await m.settle()
    const written = deferred<void>()
    patch.mockReturnValueOnce(written.promise)
    button(m, /Disconnect/).props.onClick()
    await m.settle()
    const test = deferred<{ ok: boolean }>()
    toto.testApiKey.mockReturnValueOnce(test.promise)
    button(m, /Refresh|Load my agents/).props.onClick()
    await m.settle()

    written.resolve()
    await m.settle()
    m.update({ settings: makeSettings(disconnected) } as never)
    await m.settle()
    test.resolve({ ok: true })
    await m.settle()

    expect(m.text()).not.toContain('Connected.')
    // The Refresh did not cancel the confirmed Disconnect: the key is still removed.
    expect(clearKey).toHaveBeenCalledWith('dust')
  })

  it('a Refresh started while Remove deletes the key does not paint Connected afterwards', async () => {
    const { m, clearKey } = mountCard(makeSettings(connected('wsA')))
    await m.settle()
    button(m, /I already have an API key/).props.onClick()
    await m.settle()
    const removed = deferred<void>()
    clearKey.mockReturnValueOnce(removed.promise)
    button(m, /^\s*Remove\s*$/).props.onClick()
    await m.settle()
    const test = deferred<{ ok: boolean }>()
    toto.testApiKey.mockReturnValueOnce(test.promise)
    button(m, /Refresh|Load my agents/).props.onClick()
    await m.settle()

    removed.resolve()
    await m.settle()
    m.update({ settings: makeSettings({ dustWorkspaceId: 'wsA' }) } as never)
    await m.settle()
    test.resolve({ ok: true })
    await m.settle()

    expect(m.text()).not.toContain('Connected.')
  })

  it('a newer sign-in keeps its agents while Remove switches the provider away from Dust', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const { m, patch } = mountCard(makeSettings({ ...connected('wsA'), provider: 'dust' }))
    await m.settle()
    button(m, /I already have an API key/).props.onClick()
    await m.settle()
    const switched = deferred<void>()
    patch.mockReturnValueOnce(switched.promise)
    button(m, /^\s*Remove\s*$/).props.onClick()
    await m.settle()
    expect(patch).toHaveBeenCalledTimes(1)

    m.update({ settings: makeSettings({ dustWorkspaceId: 'wsA', provider: 'dust' }) } as never)
    await m.settle()
    toto.dustListAgents.mockResolvedValueOnce({ ok: true, agents: AGENTS_B })
    toto.dustLoginPoll.mockResolvedValueOnce({ status: 'ok', workspaces: [{ sId: 'wsA', name: 'Workspace wsA' }] })
    button(m, /Set up Dust automatically/).props.onClick()
    await m.settle()
    await vi.advanceTimersByTimeAsync(5000)
    await m.settle()
    expect(basePicker(m).props.agents).toEqual(AGENTS_B)

    switched.resolve()
    await m.settle()
    expect(basePicker(m).props.agents).toEqual(AGENTS_B)
  })
})

describe('DustSetup Save after a newer run took over', () => {
  it('a Save that Reconnect took over while it activates Dust starts no agent load', async () => {
    const { m, patch } = mountCard(makeSettings({ dustWorkspaceId: 'wsA' }))
    await typeKey(m)
    const activated = deferred<void>()
    patch.mockReturnValueOnce(activated.promise)
    button(m, /^\s*Save\s*$/).props.onClick()
    await m.settle()
    // The key write refreshed the settings: the card is connected and offers Reconnect.
    m.update({ settings: makeSettings(connected('wsA')) } as never)
    await m.settle()
    expect(basePicker(m).props.agents).toEqual(AGENTS_A)
    button(m, /Reconnect/).props.onClick()
    await m.settle()
    toto.dustListAgents.mockResolvedValue({ ok: true, agents: AGENTS_B })
    const loads = toto.dustListAgents.mock.calls.length

    activated.resolve()
    await m.settle()

    expect(toto.dustListAgents).toHaveBeenCalledTimes(loads)
    expect(basePicker(m).props.agents).toEqual(AGENTS_A)
  })

  it('a Save that Disconnect took over shows no error or recovery when its key write fails', async () => {
    const saved = deferred<void>()
    const { m } = mountCard(makeSettings({ dustWorkspaceId: 'wsA' }), { saveKey: () => saved.promise })
    await typeKey(m)
    button(m, /^\s*Save\s*$/).props.onClick()
    await m.settle()
    m.update({ settings: makeSettings(connected('wsA')) } as never)
    await m.settle()
    button(m, /Disconnect/).props.onClick()
    await m.settle()

    saved.reject(new Error('The encrypted profile is locked'))
    await m.settle()

    expect(m.text()).not.toContain('Create new local profile')
    expect(basePicker(m).props.err).toBeNull()
  })
})

describe('DustSetup Refresh when the connection ping rejects', () => {
  // The listener is installed before the click: a rejection is captured and asserted here, not reported by the
  // runner as a stray error.
  it('a rejected ping reads as an unproven connection and leaves no unhandled rejection', async () => {
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown): void => void unhandled.push(reason)
    process.on('unhandledRejection', onUnhandled)
    try {
      const { m } = mountCard(makeSettings(connected('wsA')))
      await m.settle()
      toto.testApiKey.mockRejectedValueOnce(new Error('ipc closed'))
      button(m, /Refresh|Load my agents/).props.onClick()
      await m.settle()

      expect(m.text()).toContain(DUST_VALIDATE_FAILED_ERROR)
      expect(m.text()).not.toContain('Connected.')
      expect(unhandled).toEqual([])
    } finally {
      process.off('unhandledRejection', onUnhandled)
    }
  })
})

describe('DustSetup Reconnect from a connected card', () => {
  it('shows the browser step with Cancel, and Cancel gives Reconnect and Disconnect back', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const { m } = mountCard(makeSettings(connected('wsA')))
    await m.settle()
    button(m, /Reconnect/).props.onClick()
    await m.settle()

    expect(m.text()).toContain('Waiting for you to finish in your browser')
    expect(m.text()).toContain('ABCD-1234')
    button(m, /^\s*Cancel\s*$/).props.onClick()
    await m.settle()
    expect(button(m, /Reconnect/).props.disabled).toBe(false)
    expect(button(m, /Disconnect/).props.disabled).toBe(false)
  })

  it('leaves Reconnect and Disconnect usable after a failed Reconnect', async () => {
    // Feature 003 FR-004: a failed CLI install never blocks sign-in, so the failure here is the sign-in start.
    toto.dustLoginBegin.mockResolvedValueOnce({ ok: false, error: 'Could not start Dust sign-in.' })
    const { m } = mountCard(makeSettings(connected('wsA')))
    await m.settle()
    button(m, /Reconnect/).props.onClick()
    await m.settle()

    expect(m.text()).toContain('Could not start Dust sign-in.')
    expect(button(m, /Reconnect/).props.disabled).toBe(false)
    expect(button(m, /Disconnect/).props.disabled).toBe(false)
  })

  it('reaches the workspace picker and finishes the sign-in', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    toto.dustLoginPoll.mockResolvedValueOnce({ status: 'ok', workspaces: TWO_WORKSPACES })
    const { m, patch } = mountCard(makeSettings(connected('wsA')))
    await m.settle()
    button(m, /Reconnect/).props.onClick()
    await m.settle()
    await vi.advanceTimersByTimeAsync(5000)
    await m.settle()

    expect(m.text()).toContain('Pick your workspace')
    button(m, /Workspace One/).props.onClick()
    await m.settle()
    expect(toto.dustLoginPickWorkspace).toHaveBeenCalledWith('w1')
    expect(patch).toHaveBeenCalledWith({ provider: 'dust' })
    expect(button(m, /Reconnect/).props.disabled).toBe(false)
  })

  it('uses the only workspace without asking (the user already chose Dust in this card)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    toto.dustLoginPoll.mockResolvedValueOnce({ status: 'ok', workspaces: [{ sId: 'w1', name: 'Workspace One' }] })
    const { m, patch } = mountCard(makeSettings(connected('wsA')))
    await m.settle()
    button(m, /Reconnect/).props.onClick()
    await m.settle()
    await vi.advanceTimersByTimeAsync(5000)
    await m.settle()

    expect(m.text()).not.toContain('Pick your workspace')
    expect(toto.dustLoginPickWorkspace).toHaveBeenCalledWith('w1')
    expect(patch).toHaveBeenCalledWith({ provider: 'dust' })
  })

  it('uses the saved workspace when it is one of several', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const two = [
      { sId: 'w1', name: 'Workspace One' },
      { sId: 'wsA', name: 'Saved Workspace' }
    ]
    toto.dustLoginPoll.mockResolvedValueOnce({ status: 'ok', workspaces: two })
    const { m } = mountCard(makeSettings(connected('wsA')))
    await m.settle()
    button(m, /Reconnect/).props.onClick()
    await m.settle()
    await vi.advanceTimersByTimeAsync(5000)
    await m.settle()
    expect(toto.dustLoginPickWorkspace).toHaveBeenCalledWith('wsA')
    expect(m.text()).not.toContain('Pick your workspace')
  })
})

describe('DustSetup profile recovery after a newer run took over', () => {
  it('a recovery that sign-in took over saves nothing and loads no agents for the old workspace', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    toto.dustLoginPoll.mockResolvedValueOnce({ status: 'ok', workspaces: [{ sId: 'wsB', name: 'Workspace B' }] })
    const saveKey = vi.fn(async () => {}).mockRejectedValueOnce(new Error('The encrypted profile is locked'))
    const recovery = deferred<{ ok: boolean }>()
    const { m } = mountCard(makeSettings({ dustWorkspaceId: 'wsA' }), {
      saveKey,
      recoverEncryptedProfile: () => recovery.promise
    })
    await typeKey(m)
    button(m, /^\s*Save\s*$/).props.onClick()
    await m.settle()
    expect(m.text()).toContain('Create new local profile')
    button(m, /Create new local profile/).props.onClick()
    await m.settle()

    button(m, /Set up Dust automatically/).props.onClick()
    await m.settle()
    await vi.advanceTimersByTimeAsync(5000)
    await m.settle()
    m.update({ settings: makeSettings(connected('wsB')) } as never)
    await m.settle()
    expect(toto.dustLoginPickWorkspace).toHaveBeenCalledWith('wsB')
    expect(m.text()).toContain('Workspace wsB.')
    const listsBeforeRecovery = toto.dustListAgents.mock.calls.length
    recovery.resolve({ ok: true })
    await m.settle()

    expect(saveKey).toHaveBeenCalledTimes(1)
    expect(toto.dustListAgents.mock.calls.length).toBe(listsBeforeRecovery)
    expect(listsBeforeRecovery).toBeGreaterThan(0)
    expect(m.text()).not.toContain('Workspace wsA.')
  })

  it('the recovery offer goes away once a key is saved by another path', async () => {
    const saveKey = vi.fn(async () => {}).mockRejectedValueOnce(new Error('The encrypted profile is locked'))
    const { m } = mountCard(makeSettings({ dustWorkspaceId: 'wsA' }), { saveKey })
    await typeKey(m)
    button(m, /^\s*Save\s*$/).props.onClick()
    await m.settle()
    expect(m.text()).toContain('Create new local profile')

    m.update({ settings: makeSettings(connected('wsA')) } as never)
    await m.settle()
    expect(m.text()).not.toContain('Create new local profile')
  })
})

describe('DustSetup two Saves in a row', () => {
  // The Save button is disabled while saving, but Enter in the key field starts a second Save.
  it('an older Save does not re-enable the button while the newer Save is still saving', async () => {
    const first = deferred<void>()
    const second = deferred<void>()
    const saveKey = vi
      .fn(async () => {})
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)
    const { m, patch } = mountCard(makeSettings({ dustWorkspaceId: 'wsA' }), { saveKey })
    await typeKey(m)
    button(m, /^\s*Save\s*$/).props.onClick()
    await m.settle()
    expect(button(m, /^\s*Save\s*$/).props.disabled).toBe(true)
    keyInput(m).props.onKeyDown({ key: 'Enter' })
    await m.settle()

    first.resolve()
    await m.settle()
    expect(button(m, /^\s*Save\s*$/).props.disabled).toBe(true)

    second.resolve()
    await m.settle()
    expect(patch).toHaveBeenCalledTimes(1)
    expect(patch).toHaveBeenCalledWith({ provider: 'dust' })
  })
})

describe('DustSetup sign-in does not install a CLI', () => {
  it('Reconnect reaches the browser step without installing a CLI', async () => {
    const { m } = mountCard(makeSettings(connected('wsA')))
    await m.settle()
    button(m, /Reconnect/).props.onClick()
    await m.settle()

    expect(toto.dustInstallCli).not.toHaveBeenCalled()
    expect(toto.dustLoginBegin).toHaveBeenCalledTimes(1)
    expect(m.text()).toContain('Waiting for you to finish in your browser')
  })
})

describe('DustSetup Refresh after the workspace changed', () => {
  // Refresh for wsA with its list and ping held; the workspace id becomes wsB; both land. HEAD fails at
  // not.toContain('Workspace wsA.'): the list is dropped by the workspace effect, but the verdict is still written.
  it('a Refresh for workspace A writes no status once the card shows workspace B', async () => {
    const list = deferred<{ ok: boolean; agents: DustAgent[] }>()
    const test = deferred<{ ok: boolean }>()
    const { m } = mountCard(makeSettings(connected('wsA')))
    await m.settle()
    toto.dustListAgents.mockReturnValueOnce(list.promise)
    toto.testApiKey.mockReturnValueOnce(test.promise)
    button(m, /Refresh|Load my agents/).props.onClick()
    await m.settle()

    m.update({ settings: makeSettings(connected('wsB')) } as never)
    await m.settle()
    list.resolve({ ok: true, agents: AGENTS_A })
    test.resolve({ ok: true })
    await m.settle()

    expect(m.text()).not.toContain('Workspace wsA.')
    expect(m.text()).not.toContain('Connected.')
    expect(basePicker(m).props.agents).toBeNull()
  })
})

describe('DustSetup workspace picker', () => {
  // Connected card; Reconnect reaches the picker. HEAD fails at toHaveLength(1): the picker has no Cancel.
  it('has a Cancel that leaves the sign-in and gives Reconnect and Disconnect back', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    toto.dustLoginPoll.mockResolvedValueOnce({ status: 'ok', workspaces: TWO_WORKSPACES })
    const { m } = mountCard(makeSettings(connected('wsA')))
    await m.settle()
    button(m, /Reconnect/).props.onClick()
    await m.settle()
    await vi.advanceTimersByTimeAsync(5000)
    await m.settle()
    expect(m.text()).toContain('Pick your workspace')

    expect(m.byType('button').filter((e) => /^\s*Cancel\s*$/.test(textOf(e.props.children)))).toHaveLength(1)
    button(m, /^\s*Cancel\s*$/).props.onClick()
    await m.settle()

    expect(m.text()).not.toContain('Pick your workspace')
    expect(toto.dustLoginPickWorkspace).not.toHaveBeenCalled()
    expect(button(m, /Reconnect/).props.disabled).toBe(false)
    expect(button(m, /Disconnect/).props.disabled).toBe(false)
  })
})

describe('DustSetup profile recovery and the runs around it', () => {
  const unlockError = (): ReturnType<typeof vi.fn> =>
    vi.fn(async () => {}).mockRejectedValueOnce(new Error('The encrypted profile is locked'))

  it('clicking the recovery leaves a running sign-in alone until main confirms', async () => {
    const saveKey = unlockError()
    const recovery = deferred<{ ok: boolean; canceled?: boolean }>()
    const begin = deferred<{ ok: boolean; userCode?: string }>()
    const { m } = mountCard(makeSettings({ dustWorkspaceId: 'wsA' }), {
      saveKey,
      recoverEncryptedProfile: () => recovery.promise
    })
    await typeKey(m)
    button(m, /^\s*Save\s*$/).props.onClick()
    await m.settle()
    expect(m.text()).toContain('Create new local profile')
    toto.dustLoginBegin.mockReturnValueOnce(begin.promise)
    button(m, /Set up Dust automatically/).props.onClick()
    await m.settle()
    expect(toto.dustLoginCancel).not.toHaveBeenCalled()
    expect(button(m, /Starting sign-in/).props.disabled).toBe(true)

    button(m, /Create new local profile/).props.onClick()
    await m.settle()
    expect(toto.dustLoginCancel).not.toHaveBeenCalled()

    recovery.resolve({ ok: false, canceled: true })
    await m.settle()
    begin.resolve({
      ok: true,
      userCode: 'ABCD-1234',
      verificationUri: 'https://example.invalid/verify',
      intervalSec: 5,
      expiresInSec: 300
    })
    await m.settle()

    expect(m.text()).toContain('ABCD-1234')
    expect(m.text()).toContain('Recovery canceled')
    expect(saveKey).toHaveBeenCalledTimes(1)
  })

  it('a recovery that succeeded after sign-in took over withdraws its offer and does not retry', async () => {
    const saveKey = unlockError()
    const recovery = deferred<{ ok: boolean }>()
    const { m } = mountCard(makeSettings({ dustWorkspaceId: 'wsA' }), {
      saveKey,
      recoverEncryptedProfile: () => recovery.promise
    })
    await typeKey(m)
    button(m, /^\s*Save\s*$/).props.onClick()
    await m.settle()
    button(m, /Create new local profile/).props.onClick()
    await m.settle()
    toto.dustLoginBegin.mockResolvedValueOnce({ ok: false, error: 'Could not start Dust sign-in.' })
    button(m, /Set up Dust automatically/).props.onClick()
    await m.settle()

    recovery.resolve({ ok: true })
    await m.settle()

    expect(m.text()).not.toContain('Create new local profile')
    expect(saveKey).toHaveBeenCalledTimes(1)
    expect(m.text()).toContain('Could not start Dust sign-in.')
  })

  // Guard (passes at HEAD): pins the recovery's catch guard. Fails when `if (stale(run)) return` is removed from
  // the catch of recoverProfileAndRetryDustKey.
  it('a recovery that rejects after sign-in took over shows no message', async () => {
    const saveKey = unlockError()
    const recovery = deferred<{ ok: boolean }>()
    const { m } = mountCard(makeSettings({ dustWorkspaceId: 'wsA' }), {
      saveKey,
      recoverEncryptedProfile: () => recovery.promise
    })
    await typeKey(m)
    button(m, /^\s*Save\s*$/).props.onClick()
    await m.settle()
    button(m, /Create new local profile/).props.onClick()
    await m.settle()
    toto.dustLoginBegin.mockResolvedValueOnce({ ok: false, error: 'Could not start Dust sign-in.' })
    button(m, /Set up Dust automatically/).props.onClick()
    await m.settle()

    recovery.reject(new Error('archive failed'))
    await m.settle()

    expect(m.text()).not.toContain('archive failed')
    expect(button(m, /Create new local profile/).props.disabled).toBe(false)
  })
})

describe('DustSetup key save after a newer run took over', () => {
  // Guard (passes at HEAD): pins takeOver ending the key save. Fails when `setKeySaving(false)` is removed from
  // takeOver: the Save keeps its spinner because its finally no longer clears it once another run owns the card.
  it('Set up taking over during a Save gives the Save button back', async () => {
    const test = deferred<{ ok: boolean }>()
    toto.testApiKey.mockReturnValueOnce(test.promise)
    const { m } = mountCard(makeSettings({ dustWorkspaceId: 'wsA' }))
    await typeKey(m)
    button(m, /^\s*Save\s*$/).props.onClick()
    await m.settle()
    expect(button(m, /^\s*Save\s*$/).props.disabled).toBe(true)

    button(m, /Set up Dust automatically/).props.onClick()
    await m.settle()

    expect(button(m, /^\s*Save\s*$/).props.disabled).toBe(false)
  })
})

describe('DustSetup sign-in start taken over while main mints the device code', () => {
  const begun = {
    ok: true,
    userCode: 'ABCD-1234',
    verificationUri: 'https://example.invalid/verify',
    intervalSec: 5,
    expiresInSec: 300
  }

  // Reconnect with the install done and the begin held; Refresh takes over; the begin lands. HEAD fails at
  // toHaveBeenCalledTimes(1) after the Refresh: the card drops the result but never tells main, which opens the page.
  it('a takeover during the login begin tells main to drop it, and the landed begin paints nothing', async () => {
    const begin = deferred<typeof begun>()
    toto.dustLoginBegin.mockReturnValueOnce(begin.promise)
    const { m } = mountCard(makeSettings(connected('wsA')))
    await m.settle()
    button(m, /Reconnect/).props.onClick()
    await m.settle()
    expect(toto.dustLoginBegin).toHaveBeenCalledTimes(1)
    expect(toto.dustLoginCancel).not.toHaveBeenCalled()

    button(m, /Refresh|Load my agents/).props.onClick()
    await m.settle()
    expect(toto.dustLoginCancel).toHaveBeenCalledTimes(1)

    begin.resolve(begun)
    await m.settle()
    expect(m.text()).not.toContain('Waiting for you to finish in your browser')
    expect(button(m, /Reconnect/).props.disabled).toBe(false)
  })

  // Leaving Settings while the code is being minted. HEAD fails at toHaveBeenCalledTimes(1).
  it('leaving the card during the login begin tells main to drop it', async () => {
    const begin = deferred<typeof begun>()
    toto.dustLoginBegin.mockReturnValueOnce(begin.promise)
    const { m } = mountCard(makeSettings(connected('wsA')))
    await m.settle()
    button(m, /Reconnect/).props.onClick()
    await m.settle()
    expect(toto.dustLoginCancel).not.toHaveBeenCalled()

    m.unmount()

    expect(toto.dustLoginCancel).toHaveBeenCalledTimes(1)
  })

  // Guard (passes at HEAD): the browser step is not told to drop while the begin is still wanted.
  it('a begin that returns on its own reaches the browser step', async () => {
    const { m } = mountCard(makeSettings(connected('wsA')))
    await m.settle()
    button(m, /Reconnect/).props.onClick()
    await m.settle()
    expect(m.text()).toContain('Waiting for you to finish in your browser')
    expect(toto.dustLoginPickWorkspace).not.toHaveBeenCalled()
  })
})
