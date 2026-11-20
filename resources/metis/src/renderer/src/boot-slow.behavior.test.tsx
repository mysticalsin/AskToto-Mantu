import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, PublicSettingsSchema, type PublicSettings } from '@shared/ipc'
import { mountComponent } from './test-helpers/hook-runtime'

const settings = PublicSettingsSchema.parse({
  ...DEFAULT_SETTINGS,
  onboardingDone: true,
  hasApiKey: false,
  providerReady: false,
  visionReady: false,
  hasKeys: {},
  hasEncryption: true,
  resolvedMeetingsFolder: '/synthetic/meetings'
}) as PublicSettings

vi.mock('react', async (original) => {
  const runtime = await import('./test-helpers/hook-runtime')
  const react = await original<typeof import('react')>()
  return runtime.installHookRuntime(react)
})

vi.mock('./state', async (original) => {
  const actual = await original<typeof import('./state')>()
  const { useState } = await import('react')
  const ask = {
    answer: null,
    currentId: null,
    run: () => {},
    clear: () => {},
    cancel: () => {},
    retry: () => {},
    deeper: () => {},
    fail: () => {}
  }
  return {
    ...actual,
    useAutoResize: () => () => {},
    useQuietRelease: () => {},
    useAsk: () => ask,
    useSettings: () => {
      const [current, setCurrent] = useState(settings)
      ;(globalThis as { __setBootSettings?: (next: PublicSettings) => void }).__setBootSettings = setCurrent
      return {
        settings: current,
        bootError: null,
        patch: async (next: Partial<PublicSettings>) => ({ ...current, ...next }),
        refresh: async () => {},
        saveKey: async () => {},
        clearKey: async () => {},
        testKey: async () => ({ ok: true }),
        recoverEncryptedProfile: async () => ({ ok: true })
      }
    },
    useAuth: () => ({
      status: null,
      bootError: null,
      signIn: async () => ({ ok: true }),
      signOut: async () => {},
      refresh: async () => {}
    })
  }
})

vi.mock('./lib/listen', () => ({
  useListen: () => ({
    listening: false,
    paused: false,
    lines: [],
    text: () => '',
    captureDegraded: null,
    qualityDegraded: false,
    start: async () => {},
    stop: async () => {},
    pause: () => {},
    resume: () => {}
  })
}))

function installDesktop(): void {
  Object.assign(globalThis, {
    window: globalThis,
    document: {
      getElementById: () => null,
      addEventListener: () => {},
      removeEventListener: () => {},
      documentElement: { style: { setProperty: () => {} } }
    },
    addEventListener: () => {},
    removeEventListener: () => {}
  })
  const call = () => Promise.resolve({ ok: false })
  const toto: unknown = new Proxy(call, {
    get(_target, key) {
      if (key === 'then') return undefined
      if (typeof key === 'string' && key.startsWith('on')) return () => () => {}
      return toto
    }
  })
  ;(globalThis.window as { toto: unknown }).toto = toto
}

describe('post-onboarding loading strip', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('offers Reload only after the soft wait while access is still pending', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    installDesktop()
    const { App } = await import('./App')
    const mounted = mountComponent(App, {})
    await mounted.settle()
    const reload = () => mounted.byType('button').filter((el) => String(el.props.children).includes('Reload'))
    expect(reload()).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(4999)
    await mounted.settle()
    expect(reload()).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(1)
    await mounted.settle()
    expect(reload()).toHaveLength(1)
    mounted.unmount()
  })

  it('keeps the 5 s Reload wait when settings change while the strip is still pending', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    installDesktop()
    const { App } = await import('./App')
    const mounted = mountComponent(App, {})
    await mounted.settle()
    const reload = () => mounted.byType('button').filter((el) => String(el.props.children).includes('Reload'))
    expect(reload()).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(3000)
    await mounted.settle()
    const replace = (globalThis as { __setBootSettings?: (next: PublicSettings) => void }).__setBootSettings
    if (!replace) throw new Error('settings setter was not installed')
    replace({ ...settings, overlayOpacity: settings.overlayOpacity === 0.4 ? 0.8 : 0.4 })
    await mounted.settle()
    expect(reload()).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(2000)
    await mounted.settle()
    expect(reload()).toHaveLength(1)
    mounted.unmount()
  })
})
