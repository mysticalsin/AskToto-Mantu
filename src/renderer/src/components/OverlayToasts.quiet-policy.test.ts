import { afterEach, describe, expect, it, vi } from 'vitest'
import type { QuietPolicy } from '@shared/quiet-mode-settings'
import { deferred, mountComponent } from '../test-helpers/hook-runtime'
import { NewMeetingToast } from './NewMeetingToast'
import { OverlayToasts, type OverlayToastsProps } from './OverlayToasts'
import { RecoveredDraftToast } from './RecoveredDraftToast'
import { UpdateReadyToast } from './UpdateReadyToast'

vi.mock('react', async (original) =>
  (await import('../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)

const ALLOW: QuietPolicy = {
  toast: 'allow',
  sound: 'allow',
  proactiveSuggestion: 'allow',
  autoAnswerCard: 'allow',
  coachCue: 'allow'
}
const DEFER: QuietPolicy = {
  toast: 'defer',
  sound: 'drop',
  proactiveSuggestion: 'defer',
  autoAnswerCard: 'defer',
  coachCue: 'defer'
}

function overlayProps(): OverlayToastsProps {
  return {
    minimized: false,
    updateReady: { open: true, version: '2.4.0' },
    onDismissUpdate: vi.fn(),
    newMeetingToast: false,
    onDismissNewMeeting: vi.fn(),
    recoveredDraftCount: 0,
    onOpenRecoveredHistory: vi.fn(),
    onDismissRecoveredDrafts: vi.fn(),
    visibilityToast: null,
    onDismissVisibility: vi.fn(),
    openMeetingError: null,
    onDismissOpenMeetingError: vi.fn(),
    operatorGateNotice: null,
    onDismissOperatorGate: vi.fn(),
    listening: false,
    lastConsentReminderAt: 0,
    requireConsentIndicator: false,
    consentReminderOpen: false,
    onConsentReminderOpenChange: vi.fn(),
    onDeclineConsent: vi.fn(),
    onCancelConsent: vi.fn(),
    onDismissConsent: vi.fn(),
    onAckConsentReminder: vi.fn(),
    onOpenShortcuts: vi.fn()
  }
}

function toastOpen(mounted: ReturnType<typeof mountComponent>): boolean {
  return mounted.byType(UpdateReadyToast)[0]?.props.open === true
}

function installBridge(initial: QuietPolicy | Promise<QuietPolicy>): {
  policy: Array<(policy: unknown) => void>
  settings: Array<() => void>
  focus: Array<() => void>
  removed: ReturnType<typeof vi.fn>
  unsubscribed: ReturnType<typeof vi.fn>
  getQuietPolicy: ReturnType<typeof vi.fn>
} {
  const policy: Array<(policy: unknown) => void> = []
  const settings: Array<() => void> = []
  const focus: Array<() => void> = []
  const removed = vi.fn()
  const unsubscribed = vi.fn()
  const getQuietPolicy = vi.fn(() => Promise.resolve(initial))
  vi.stubGlobal('window', {
    addEventListener: (type: string, cb: () => void) => {
      if (type === 'focus') focus.push(cb)
    },
    removeEventListener: removed,
    toto: {
      getQuietPolicy,
      onSettingsChanged: (cb: () => void) => {
        settings.push(cb)
        return () => {}
      },
      onQuietPolicyChanged: (cb: (policy: unknown) => void) => {
        policy.push(cb)
        return () => {
          unsubscribed()
          const index = policy.indexOf(cb)
          if (index >= 0) policy.splice(index, 1)
        }
      },
      onQuietOutputReleased: () => () => {},
      quietOutputOffer: () => Promise.resolve(),
      getShortcutFailures: () => Promise.resolve([]),
      onShortcutFailures: () => () => {}
    }
  })
  return { policy, settings, focus, removed, unsubscribed, getQuietPolicy }
}

describe('OverlayToasts follows a pushed quiet policy', () => {
  let mounted: ReturnType<typeof mountComponent> | null = null

  afterEach(() => {
    mounted?.unmount()
    mounted = null
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('does not poll quiet policy on a one-second timer', () => {
    installBridge(ALLOW)
    const interval = vi.spyOn(globalThis, 'setInterval')
    mounted = mountComponent(OverlayToasts, overlayProps())
    const polled = interval.mock.calls.filter((call) => call[1] === 1000)
    expect(polled).toEqual([])
  })

  it('a share that starts after mount suppresses the update toast without a settings event', async () => {
    const bridge = installBridge(ALLOW)
    mounted = mountComponent(OverlayToasts, overlayProps())
    await mounted.settle()
    expect(toastOpen(mounted)).toBe(true)
    expect(bridge.policy).toHaveLength(1)
    bridge.policy[0]?.(DEFER)
    await mounted.settle()
    expect(toastOpen(mounted)).toBe(false)
    expect(bridge.settings).toHaveLength(1)
    expect(mounted.byType(NewMeetingToast)[0]?.props.open).toBe(false)
    mounted.update({ newMeetingToast: true })
    expect(mounted.byType(NewMeetingToast)[0]?.props.open).toBe(true)
  })

  it('a share that ends after mount releases the update toast without a settings event', async () => {
    const bridge = installBridge(DEFER)
    mounted = mountComponent(OverlayToasts, overlayProps())
    await mounted.settle()
    expect(toastOpen(mounted)).toBe(false)
    bridge.policy[0]?.(ALLOW)
    await mounted.settle()
    expect(toastOpen(mounted)).toBe(true)
    bridge.settings[0]?.()
    expect(bridge.getQuietPolicy).toHaveBeenCalled()
  })

  it('an unreadable share alone holds none of the three notices, a recording still does', async () => {
    installBridge({ ...DEFER, coachCue: 'allow' })
    mounted = mountComponent(OverlayToasts, { ...overlayProps(), recoveredDraftCount: 1 })
    await mounted.settle()
    const recovered = (): unknown => mounted?.byType(RecoveredDraftToast)[0]?.props.count
    expect([toastOpen(mounted), recovered()]).toEqual([true, 0])
    mounted.update({ updateReady: { open: false } })
    expect(recovered()).toBe(1)
    mounted.update({ listening: true, minimized: true })
    expect(recovered()).toBe(0)
    // A notice that is held back takes no room next to the small pill either.
    expect(mounted.all()[0]?.props['data-hug-width']).toBeUndefined()
    mounted.update({ listening: false })
    expect(recovered()).toBe(1)
  })

  it('refreshes once when the window gains focus', async () => {
    const bridge = installBridge(ALLOW)
    mounted = mountComponent(OverlayToasts, overlayProps())
    await mounted.settle()
    expect(bridge.getQuietPolicy).toHaveBeenCalledTimes(1)
    expect(bridge.focus).toHaveLength(1)
    bridge.focus[0]?.()
    await mounted.settle()
    expect(bridge.getQuietPolicy).toHaveBeenCalledTimes(2)
  })

  it('a malformed push does not cancel an in-flight allow fetch', async () => {
    const gate = deferred<QuietPolicy>()
    const bridge = installBridge(gate.promise)
    mounted = mountComponent(OverlayToasts, overlayProps())
    expect(bridge.policy).toHaveLength(1)
    bridge.policy[0]?.({})
    bridge.policy[0]?.(null)
    gate.resolve(ALLOW)
    await mounted.settle()
    expect(toastOpen(mounted)).toBe(true)
  })

  it('a late allow fetch does not reopen a toast a share already suppressed', async () => {
    const gate = deferred<QuietPolicy>()
    const bridge = installBridge(gate.promise)
    mounted = mountComponent(OverlayToasts, overlayProps())
    bridge.policy[0]?.(DEFER)
    gate.resolve(ALLOW)
    await mounted.settle()
    expect(toastOpen(mounted)).toBe(false)
  })

  it('ignores an empty or malformed push and a push after unmount', async () => {
    const bridge = installBridge(ALLOW)
    mounted = mountComponent(OverlayToasts, overlayProps())
    await mounted.settle()
    bridge.policy[0]?.({})
    bridge.policy[0]?.({ toast: 'defer' })
    bridge.policy[0]?.(null)
    await mounted.settle()
    expect(toastOpen(mounted)).toBe(true)
    const push = bridge.policy[0]!
    mounted.unmount()
    mounted = null
    expect(bridge.unsubscribed).toHaveBeenCalledTimes(1)
    expect(bridge.removed).toHaveBeenCalled()
    expect(() => push(DEFER)).not.toThrow()
  })

  it('subscribes once across a rerender', () => {
    const bridge = installBridge(ALLOW)
    mounted = mountComponent(OverlayToasts, overlayProps())
    mounted.update({ minimized: true })
    expect(bridge.policy).toHaveLength(1)
    expect(bridge.focus).toHaveLength(1)
  })
})
