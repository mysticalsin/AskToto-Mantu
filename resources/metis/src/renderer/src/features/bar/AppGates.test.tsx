import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReactElement } from 'react'
import { mountComponent } from '../../test-helpers/hook-runtime'
import { LicenseGate } from '../../components/LicenseGate'
import { OnboardingV2 } from '../../components/OnboardingExperience'
import { SignInWall } from '../../components/SignInWall'
import { SettingsSheet } from '../../ui/PanelLoading'
import { renderAppGate, useAppBootGates } from './AppGates'

vi.mock('react', async (original) =>
  (await import('../../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)

type Boot = ReturnType<typeof useAppBootGates>
type BootInput = Parameters<typeof useAppBootGates>[0]
type GateInput = Parameters<typeof renderAppGate>[0]

const bootApi: { current: Boot | null } = { current: null }

function BootProbe({ input }: { input: BootInput }): null {
  bootApi.current = useAppBootGates(input)
  return null
}

const licenseGate = vi.fn(async () => ({ gateEnabled: true, allowed: false, reason: 'not_activated' as const }))

function installWindow(): void {
  const win = {
    toto: { licenseGate },
    setTimeout: (...args: Parameters<typeof setTimeout>) => globalThis.setTimeout(...args),
    clearTimeout: (...args: Parameters<typeof clearTimeout>) => globalThis.clearTimeout(...args),
    location: { reload: vi.fn() }
  }
  Object.assign(globalThis, { window: win })
}

async function flush(): Promise<void> {
  for (let i = 0; i < 30; i += 1) await Promise.resolve()
}

function bootInput(over: Record<string, unknown> = {}): BootInput {
  return {
    licenseEnforced: false,
    settings: { onboardingDone: true },
    auth: { status: { configured: false, enforced: false, signedIn: true } },
    bootError: null,
    refresh: vi.fn(async () => {}),
    ...over
  } as BootInput
}

function gateProps(over: Record<string, unknown> = {}): GateInput {
  return {
    licenseEnforced: false,
    licenseGate: null,
    recheckLicenseGate: vi.fn(async () => {}),
    settings: { onboardingDone: true, microsoftAuth: 'skipped' },
    windowDrag: {},
    setRoot: () => {},
    auth: {
      status: { configured: false, enforced: false, signedIn: true },
      bootError: null,
      signIn: vi.fn(async () => ({})),
      refresh: vi.fn(async () => {})
    },
    view: 'answer',
    settingsBody: null,
    openSettings: vi.fn(),
    saveKey: vi.fn(async () => {}),
    recoverEncryptedProfile: vi.fn(async () => ({})),
    patch: vi.fn(async (p: object) => p),
    refresh: vi.fn(async () => {}),
    bootError: null,
    settingsBootError: null,
    bootSlow: false,
    ...over
  } as GateInput
}

function walk(node: unknown, visit: (el: ReactElement) => void): void {
  if (Array.isArray(node)) {
    node.forEach((child) => walk(child, visit))
    return
  }
  if (!node || typeof node !== 'object' || !('props' in node)) return
  const el = node as ReactElement
  visit(el)
  walk((el.props as { children?: unknown }).children, visit)
}

function typesIn(node: unknown): Set<unknown> {
  const found = new Set<unknown>()
  walk(node, (el) => found.add(el.type))
  return found
}

function textIn(node: unknown): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textIn).join('')
  if (node && typeof node === 'object' && 'props' in node) {
    return textIn((node as ReactElement).props.children)
  }
  return ''
}

describe('renderAppGate', () => {
  it('follows license, then sign-in, then onboarding, then the boot strip, then the main UI', () => {
    const denied = renderAppGate(
      gateProps({
        licenseEnforced: true,
        licenseGate: { gateEnabled: true, allowed: false, reason: 'not_activated' },
        settings: null,
        auth: { status: null, bootError: null, signIn: vi.fn(), refresh: vi.fn() }
      })
    )
    expect(typesIn(denied).has(LicenseGate)).toBe(true)
    expect(typesIn(denied).has(SignInWall)).toBe(false)
    expect(typesIn(denied).has(OnboardingV2)).toBe(false)

    const wall = renderAppGate(
      gateProps({
        settings: { onboardingDone: true, microsoftAuth: 'required' },
        auth: {
          status: { configured: true, enforced: true, signedIn: false },
          bootError: null,
          signIn: vi.fn(),
          refresh: vi.fn()
        }
      })
    )
    expect(typesIn(wall).has(SignInWall)).toBe(true)
    expect(typesIn(wall).has(OnboardingV2)).toBe(false)

    const tour = renderAppGate(
      gateProps({
        settings: null,
        auth: { status: null, bootError: null, signIn: vi.fn(), refresh: vi.fn() }
      })
    )
    expect(typesIn(tour).has(OnboardingV2)).toBe(true)
    expect(typesIn(tour).has(SignInWall)).toBe(false)

    const loading = renderAppGate(
      gateProps({
        settings: { onboardingDone: true, microsoftAuth: 'skipped' },
        auth: { status: null, bootError: null, signIn: vi.fn(), refresh: vi.fn() }
      })
    )
    expect(loading).not.toBeNull()
    expect(typesIn(loading).has(OnboardingV2)).toBe(false)
    expect(textIn(loading)).not.toContain('Métis couldn’t start')

    const ready = renderAppGate(gateProps())
    expect(ready).toBeNull()
  })

  it('keeps Settings reachable from the sign-in wall and from onboarding', () => {
    const signInSettings = renderAppGate(
      gateProps({
        view: 'settings',
        settings: { onboardingDone: true, microsoftAuth: 'required' },
        settingsBody: 'settings-body',
        auth: {
          status: { configured: true, enforced: true, signedIn: false },
          bootError: null,
          signIn: vi.fn(),
          refresh: vi.fn()
        }
      })
    )
    expect(typesIn(signInSettings).has(SettingsSheet)).toBe(true)
    expect(typesIn(signInSettings).has(SignInWall)).toBe(false)

    const skipped = renderAppGate(
      gateProps({
        settings: { onboardingDone: true, microsoftAuth: 'skipped' },
        auth: {
          status: { configured: true, enforced: true, signedIn: false },
          bootError: null,
          signIn: vi.fn(),
          refresh: vi.fn()
        }
      })
    )
    expect(typesIn(skipped).has(SignInWall)).toBe(true)
    let dismiss: unknown = 'missing'
    walk(skipped, (el) => {
      if (el.type === SignInWall) dismiss = (el.props as { onDismiss?: unknown }).onDismiss
    })
    expect(dismiss).toBeUndefined()

    const tourSettings = renderAppGate(
      gateProps({
        view: 'settings',
        settings: { onboardingDone: false },
        settingsBody: 'settings-body',
        auth: {
          status: { configured: false, enforced: false, signedIn: false },
          bootError: null,
          signIn: vi.fn(),
          refresh: vi.fn()
        }
      })
    )
    expect(typesIn(tourSettings).has(SettingsSheet)).toBe(true)
    expect(typesIn(tourSettings).has(OnboardingV2)).toBe(false)
  })

  it('shows the onboarding recovery card instead of the tour when auth boot failed', () => {
    const card = renderAppGate(
      gateProps({
        settings: null,
        auth: { status: null, bootError: 'timeout', signIn: vi.fn(), refresh: vi.fn() }
      })
    )
    expect(textIn(card)).toContain('Métis needs to check access')
    expect(textIn(card)).toContain('Try again')
    expect(textIn(card)).not.toContain('timeout')
    expect(typesIn(card).has(OnboardingV2)).toBe(false)
  })

  it('does not show the license gate when enforcement is off, even if a verdict would deny', () => {
    const view = renderAppGate(
      gateProps({
        licenseEnforced: false,
        licenseGate: { gateEnabled: true, allowed: false, reason: 'expired_grace' }
      })
    )
    expect(view).toBeNull()
    expect(typesIn(view).has(LicenseGate)).toBe(false)
  })
})

describe('useAppBootGates', () => {
  beforeEach(() => {
    licenseGate.mockReset()
    licenseGate.mockResolvedValue({ gateEnabled: true, allowed: false, reason: 'not_activated' })
    installWindow()
  })

  it('fails open when the license check rejects, and stays closed when enforcement is off', async () => {
    licenseGate.mockRejectedValue(new Error('license down'))
    mountComponent(BootProbe as never, { input: bootInput({ licenseEnforced: true }) } as never)
    await flush()
    expect(bootApi.current?.licenseGate).toEqual({ gateEnabled: true, allowed: true })

    mountComponent(BootProbe as never, { input: bootInput({ licenseEnforced: false }) } as never)
    await flush()
    expect(bootApi.current?.licenseGate).toBeNull()
  })

  it('fails open when the license check never returns', async () => {
    vi.useFakeTimers()
    installWindow()
    licenseGate.mockImplementation(() => new Promise(() => {}))
    mountComponent(BootProbe as never, { input: bootInput({ licenseEnforced: true }) } as never)
    await vi.advanceTimersByTimeAsync(4999)
    await flush()
    expect(bootApi.current?.licenseGate).toBeNull()
    await vi.advanceTimersByTimeAsync(1)
    await flush()
    expect(bootApi.current?.licenseGate).toEqual({ gateEnabled: true, allowed: true })
    vi.useRealTimers()
  })

  it('marks the post-onboarding strip slow after five seconds', async () => {
    vi.useFakeTimers()
    installWindow()
    mountComponent(
      BootProbe as never,
      {
        input: bootInput({
          licenseEnforced: false,
          settings: { onboardingDone: true },
          auth: { status: null },
          bootError: null
        })
      } as never
    )
    expect(bootApi.current?.bootSlow).toBe(false)
    await vi.advanceTimersByTimeAsync(5000)
    await flush()
    expect(bootApi.current?.bootSlow).toBe(true)
    vi.useRealTimers()
  })

  it('replaces a timed-out fail-open when the real verdict arrives later', async () => {
    vi.useFakeTimers()
    try {
      installWindow()
      let settle: (verdict: { gateEnabled: boolean; allowed: boolean; reason: string }) => void = () => {}
      licenseGate.mockImplementation(
        () =>
          new Promise((resolve) => {
            settle = resolve
          })
      )
      mountComponent(BootProbe as never, { input: bootInput({ licenseEnforced: true }) } as never)
      await vi.advanceTimersByTimeAsync(5000)
      await flush()
      expect(bootApi.current?.licenseGate).toEqual({ gateEnabled: true, allowed: true })
      settle({ gateEnabled: true, allowed: false, reason: 'revoked' })
      await flush()
      expect(bootApi.current?.licenseGate).toEqual({
        gateEnabled: true,
        allowed: false,
        reason: 'revoked'
      })
    } finally {
      vi.useRealTimers()
    }
  })

  it('leaves the current verdict in place when a recheck rejects', async () => {
    installWindow()
    const refresh = vi.fn(async () => {})
    mountComponent(
      BootProbe as never,
      { input: bootInput({ licenseEnforced: true, refresh }) } as never
    )
    await flush()
    expect(bootApi.current?.licenseGate).toEqual({
      gateEnabled: true,
      allowed: false,
      reason: 'not_activated'
    })
    licenseGate.mockRejectedValueOnce(new Error('offline'))
    await expect(bootApi.current?.recheckLicenseGate()).rejects.toThrow('offline')
    expect(bootApi.current?.licenseGate).toEqual({
      gateEnabled: true,
      allowed: false,
      reason: 'not_activated'
    })
    expect(refresh).toHaveBeenCalled()
  })
})
