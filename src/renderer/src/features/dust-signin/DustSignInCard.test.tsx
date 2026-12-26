/**
 * Settings Dust card. Mocked IPC only. Dust stays an option: rendering the card does not select it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, PublicSettingsSchema, type PublicSettings } from '@shared/ipc'
import {
  mountComponent,
  provideContext,
  resetContexts,
  textOf,
  type El
} from '../../test-helpers/hook-runtime'
import { ConfirmContext } from '../../ui/confirm-context'
import { DustSignInCard } from './DustSignInCard'

vi.mock('react', async (original) =>
  (await import('../../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)

function settings(overrides: Partial<PublicSettings> = {}): PublicSettings {
  return PublicSettingsSchema.parse({
    ...DEFAULT_SETTINGS,
    hasApiKey: false,
    providerReady: false,
    visionReady: false,
    hasKeys: {},
    hasEncryption: true,
    masterKeyInKeychain: true,
    resolvedMeetingsFolder: '',
    ...overrides
  })
}

let begin: ReturnType<typeof vi.fn>
let poll: ReturnType<typeof vi.fn>
let pick: ReturnType<typeof vi.fn>
let cancelLogin: ReturnType<typeof vi.fn>

const button = (m: ReturnType<typeof mountComponent>, label: RegExp): El =>
  m.one((e) => e.type === 'button' && label.test(textOf(e.props.children)), `button ${label}`)

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
  begin = vi.fn(async () => ({ ok: true, userCode: 'CODE-1234', intervalSec: 1, expiresInSec: 30 }))
  poll = vi.fn(async () => ({ status: 'pending' }))
  pick = vi.fn(async () => ({ ok: true }))
  cancelLogin = vi.fn(async () => undefined)
  provideContext(ConfirmContext, async () => true)
  vi.stubGlobal('window', {
    toto: {
      dustLoginBegin: begin,
      dustLoginPoll: poll,
      dustLoginPickWorkspace: pick,
      dustLoginCancel: cancelLogin
    }
  })
})

afterEach(() => {
  resetContexts()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('DustSignInCard', () => {
  it('offers Sign in with Dust and does not make Dust the active provider', async () => {
    const patch = vi.fn(async () => undefined)
    const m = mountComponent(DustSignInCard, {
      settings: settings({ provider: 'anthropic' }),
      patch,
      clearKey: async () => {},
      refresh: async () => {}
    })
    await m.settle()
    expect(m.text()).toContain('Sign in with Dust')
    expect(patch).not.toHaveBeenCalled()
    expect(m.text().toLowerCase()).not.toContain('skip')
    expect(DEFAULT_SETTINGS.provider).not.toBe('dust')
  })

  it('starts the browser sign-in and shows the confirmation code', async () => {
    let release: (value: unknown) => void = () => {}
    poll.mockReturnValue(new Promise((resolve) => { release = resolve }))
    const m = mountComponent(DustSignInCard, {
      settings: settings(),
      patch: async () => {},
      clearKey: async () => {},
      refresh: async () => {}
    })
    await m.settle()
    button(m, /Sign in with Dust/).props.onClick()
    await m.settle()
    expect(begin).toHaveBeenCalledTimes(1)
    expect(m.text()).toContain('CODE-1234')
    button(m, /^Cancel$/).props.onClick()
    await m.settle()
    expect(cancelLogin).toHaveBeenCalled()
    release({ status: 'ok', workspaces: [{ sId: 'ws-example', name: 'Example workspace' }] })
    await m.settle()
    expect(pick).not.toHaveBeenCalled()
  })

  it('asks which workspace when several come back', async () => {
    poll.mockResolvedValue({
      status: 'ok',
      workspaces: [
        { sId: 'ws-a', name: 'Example A' },
        { sId: 'ws-b', name: 'Example B' }
      ]
    })
    const m = mountComponent(DustSignInCard, {
      settings: settings(),
      patch: async () => {},
      clearKey: async () => {},
      refresh: async () => {}
    })
    await m.settle()
    button(m, /Sign in with Dust/).props.onClick()
    await m.settle()
    await vi.advanceTimersByTimeAsync(1100)
    await m.settle()
    expect(m.text()).toContain('Example A')
    expect(m.text()).toContain('Example B')
    button(m, /Example B/).props.onClick()
    await m.settle()
    expect(pick).toHaveBeenCalledWith('ws-b')
    expect(m.text()).toContain('Example B')
  })

  it('shows a connected workspace and disconnects only after confirmation', async () => {
    const patch = vi.fn(async () => undefined)
    const clearKey = vi.fn(async () => undefined)
    const current = settings({
      provider: 'anthropic',
      hasKeys: { dust: true },
      dustWorkspaceId: 'ws-example',
      providerModels: { ...DEFAULT_SETTINGS.providerModels, dust: 'agent-example' }
    })
    const m = mountComponent(DustSignInCard, {
      settings: current,
      patch,
      clearKey,
      refresh: async () => {}
    })
    await m.settle()
    expect(m.text()).toContain('Connected')
    expect(m.text()).toContain('ws-example')
    button(m, /^Disconnect$/).props.onClick()
    await m.settle()
    expect(clearKey).toHaveBeenCalledWith('dust')
    expect(patch).toHaveBeenCalled()
    const written = patch.mock.calls[0][0] as { dustWorkspaceId?: string; provider?: string }
    expect(written.dustWorkspaceId).toBe('')
    expect(written.provider).not.toBe('dust')
  })

  it('leaves the connection in place when disconnect is declined', async () => {
    provideContext(ConfirmContext, async () => false)
    const patch = vi.fn(async () => undefined)
    const clearKey = vi.fn(async () => undefined)
    const m = mountComponent(DustSignInCard, {
      settings: settings({
        hasKeys: { dust: true },
        dustWorkspaceId: 'ws-example',
        providerModels: { ...DEFAULT_SETTINGS.providerModels, dust: 'agent-example' }
      }),
      patch,
      clearKey,
      refresh: async () => {}
    })
    await m.settle()
    button(m, /^Disconnect$/).props.onClick()
    await m.settle()
    expect(patch).not.toHaveBeenCalled()
    expect(clearKey).not.toHaveBeenCalled()
    expect(m.text()).toContain('Connected')
  })

  it('shows a plain error when sign-in cannot start', async () => {
    begin.mockResolvedValue({ ok: false, error: 'network down' })
    const m = mountComponent(DustSignInCard, {
      settings: settings(),
      patch: async () => {},
      clearKey: async () => {},
      refresh: async () => {}
    })
    await m.settle()
    button(m, /Sign in with Dust/).props.onClick()
    await m.settle()
    expect(m.text()).toContain("Can't reach Dust right now")
    expect(m.text()).toContain('Try again')
  })

  it('does not offer sign-in when the organization blocks Dust', async () => {
    const m = mountComponent(DustSignInCard, {
      settings: settings({ allowedProviders: ['anthropic'] }),
      patch: async () => {},
      clearKey: async () => {},
      refresh: async () => {}
    })
    await m.settle()
    expect(m.text()).toContain('does not allow Dust')
    expect(m.all().some((el) => el.type === 'button' && /Sign in with Dust/.test(textOf(el.props.children)))).toBe(
      false
    )
  })
})
