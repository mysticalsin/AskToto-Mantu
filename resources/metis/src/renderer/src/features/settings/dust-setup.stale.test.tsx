/**
 * DustSetup results that land after the situation changed: an agent list for a workspace the user already left,
 * overlapping loads, a slow session probe that finishes after a successful Connect, and IPC calls that reject.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, PublicSettingsSchema, type DustAgent, type PublicSettings } from '@shared/ipc'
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
    dustLoginPickWorkspace: vi.fn(async () => ({ ok: true }))
  }
  vi.stubGlobal('window', { toto, navigator: { platform: 'MacIntel' } })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function mountCard(settings: PublicSettings) {
  const patch = vi.fn(async (_p?: unknown) => {})
  const m = mountComponent(
    DustSetup as never,
    {
      settings,
      patch,
      saveKey: vi.fn(async () => {}),
      clearKey: vi.fn(async () => {}),
      recoverEncryptedProfile: vi.fn(async () => ({ ok: true })),
      active: false
    } as never
  ) as Mounted<never>
  return { m, patch }
}
const button = (m: Mounted<never>, label: RegExp): El =>
  m.one((e) => e.type === 'button' && label.test(textOf(e.props.children)), `button ${label}`)
const basePicker = (m: Mounted<never>): El =>
  m.one((e) => e.type === AgentPicker && e.props.label === 'Base agent', 'base agent picker')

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

describe('DustSetup session probe on open', () => {
  it('does not overwrite a successful Connect when the probe finishes afterwards', async () => {
    const probe = deferred<{ ok: boolean }>()
    toto.dustProbeSession.mockReturnValueOnce(probe.promise)
    const { m } = mountCard(
      makeSettings({ ...connected('wsA'), dustTokenMintedAt: 1_700_000_000_000, dustSessionOrigin: 'cli' })
    )
    await m.settle()
    expect(toto.dustProbeSession).toHaveBeenCalledTimes(1)

    // The user disconnects, then imports the CLI session again while the first probe is still out.
    m.update({ settings: makeSettings(disconnected) } as never)
    await m.settle()
    button(m, /Import that session/).props.onClick()
    await m.settle()
    expect(m.text()).toContain('Connected.')

    probe.resolve({ ok: false })
    await m.settle()

    expect(m.text()).toContain('Connected.')
    expect(m.text()).not.toContain('Your Dust CLI session ended')
  })
})

describe('DustSetup when an IPC rejects', () => {
  it('importing the CLI session clears the busy state and shows an error', async () => {
    toto.dustImportCli.mockRejectedValueOnce(new Error('ipc closed'))
    const { m } = mountCard(makeSettings(disconnected))
    button(m, /Import that session/).props.onClick()
    await m.settle()

    expect(button(m, /Import that session/).props.disabled).toBe(false)
    expect(m.text()).toMatch(/Could not/)
  })

  it('the automatic setup leaves "Installing" with an error when the install call rejects', async () => {
    toto.dustInstallCli.mockRejectedValueOnce(new Error('ipc closed'))
    const { m } = mountCard(makeSettings(disconnected))
    button(m, /Set up Dust automatically|Installing Dust CLI/).props.onClick()
    await m.settle()

    expect(button(m, /Set up Dust automatically/).props.disabled).toBe(false)
    expect(m.text()).toMatch(/Could not/)
  })

  it('picking a workspace leaves "finishing" with an error when the call rejects', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    toto.dustLoginPoll.mockResolvedValueOnce({ status: 'ok', workspaces: [{ sId: 'w1', name: 'Workspace One' }] })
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

describe('DustSetup first connect into a workspace', () => {
  it('keeps the agent list a connect is loading when the settings update for that same workspace lands', async () => {
    const lists: Array<ReturnType<typeof deferred<{ ok: boolean; agents: DustAgent[] }>>> = []
    toto.dustListAgents.mockImplementation(() => {
      const d = deferred<{ ok: boolean; agents: DustAgent[] }>()
      lists.push(d)
      return d.promise
    })
    const { m } = mountCard(makeSettings(disconnected))
    button(m, /Import that session/).props.onClick()
    await m.settle()
    // The import saved the workspace and the connect check is now loading its agents.
    expect(lists).toHaveLength(1)

    m.update({ settings: makeSettings(connected('wsA')) } as never)
    await m.settle()
    for (const d of lists) d.resolve({ ok: true, agents: AGENTS_A })
    await m.settle()

    expect(basePicker(m).props.agents).toEqual(AGENTS_A)
    expect(basePicker(m).props.loading).toBe(false)
  })
})
