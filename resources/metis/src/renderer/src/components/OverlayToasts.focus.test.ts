import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { QuietDeferredBatch, QuietOutputChannel, QuietPolicy } from '@shared/quiet-mode-settings'
import { deferred, type El, mountComponent, textOf } from '../test-helpers/hook-runtime'
import { OverlayToasts, type OverlayToastsProps } from './OverlayToasts'
import { UpdateReadyToast } from './UpdateReadyToast'

vi.mock('react', async (original) =>
  (await import('../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)

const ALLOW: QuietPolicy = {
  toast: 'allow',
  sound: 'allow',
  spokenReply: 'allow',
  proactiveSuggestion: 'allow',
  autoAnswerCard: 'allow',
  coachCue: 'allow'
}
const HELD = 'Métis held background updates while quiet. They are ready now.'
const NOT_READY = 'The update is not ready to install yet.'

let onReleased: ((batch: QuietDeferredBatch) => void) | null = null

function batch(channels: QuietOutputChannel[]): QuietDeferredBatch {
  return { channels, startedAtMs: 1, releasedAtMs: 2 }
}

function stub(installUpdate: ReturnType<typeof vi.fn>, policy: Promise<QuietPolicy>): void {
  onReleased = null
  vi.stubGlobal('window', {
    toto: {
      installUpdate,
      getQuietPolicy: () => policy,
      onSettingsChanged: () => () => {},
      onMeetingPhaseChanged: () => () => {},
      onQuietOutputReleased: (cb: (next: QuietDeferredBatch) => void) => {
        onReleased = cb
        return () => {
          onReleased = null
        }
      },
      quietOutputOffer: () => Promise.resolve(),
      getShortcutFailures: () => Promise.resolve([]),
      onShortcutFailures: () => () => {}
    }
  })
}

function props(over: Partial<OverlayToastsProps> = {}): OverlayToastsProps {
  return {
    minimized: false,
    updateReady: { open: false },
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
    onOpenShortcuts: vi.fn(),
    ...over
  }
}

function className(el: El): string {
  return typeof el.props.className === 'string' ? el.props.className : ''
}

function dismissButtons(mounted: ReturnType<typeof mountComponent>): El[] {
  return mounted.all().filter((el) => el.type === 'button' && textOf(el).trim() === 'Dismiss')
}

describe('overlay toast actions expose a focus ring', () => {
  let installUpdate: ReturnType<typeof vi.fn>
  let mounted: ReturnType<typeof mountComponent>

  afterEach(() => {
    mounted?.unmount()
    vi.unstubAllGlobals()
  })

  async function showRestart(updateOpen: boolean): Promise<void> {
    installUpdate = vi.fn().mockResolvedValue({ installed: false, reason: 'not-ready' })
    stub(installUpdate, Promise.resolve(ALLOW))
    mounted = mountComponent(OverlayToasts, props({ updateReady: { open: updateOpen, version: '2.4.0' } }))
    await mounted.settle()
    const toast = mounted.byType(UpdateReadyToast)
    expect(toast).toHaveLength(1)
    toast[0]!.props.onRestart()
    await mounted.settle()
  }

  it('puts a focus ring on the restart outcome Dismiss button', async () => {
    await showRestart(true)
    expect(mounted.text()).toContain(NOT_READY)
    const button = dismissButtons(mounted)
    expect(button).toHaveLength(1)
    expect(className(button[0]!)).toContain('focus-ring')
    expect(className(button[0]!)).toContain('no-drag')
    expect(button[0]!.props.type).toBe('button')
    button[0]!.props.onClick()
    await mounted.settle()
    expect(mounted.text()).not.toContain(NOT_READY)
    expect(dismissButtons(mounted)).toHaveLength(0)
  })

  it('puts a focus ring on restart Dismiss when installUpdate throws', async () => {
    installUpdate = vi.fn(() => {
      throw new Error('bridge-missing')
    })
    stub(installUpdate, Promise.resolve(ALLOW))
    mounted = mountComponent(OverlayToasts, props({ updateReady: { open: true, version: '2.4.0' } }))
    await mounted.settle()
    expect(() => mounted.byType(UpdateReadyToast)[0]!.props.onRestart()).not.toThrow()
    await mounted.settle()
    const button = dismissButtons(mounted)
    expect(button).toHaveLength(1)
    expect(className(button[0]!)).toContain('focus-ring')
    expect(mounted.text()).not.toContain('bridge-missing')
  })

  it('puts a focus ring on restart Dismiss while the quiet policy never resolves', async () => {
    const gate = deferred<QuietPolicy>()
    installUpdate = vi.fn().mockResolvedValue({ installed: false, reason: 'not-ready' })
    stub(installUpdate, gate.promise)
    mounted = mountComponent(OverlayToasts, props({ updateReady: { open: true, version: '2.4.0' } }))
    mounted.byType(UpdateReadyToast)[0]!.props.onRestart()
    await mounted.settle()
    expect(className(dismissButtons(mounted)[0]!)).toContain('focus-ring')
    expect(mounted.text()).not.toContain(HELD)
    mounted.unmount()
    gate.resolve(ALLOW)
  })

  it('puts a focus ring on the quiet-release Dismiss button', async () => {
    installUpdate = vi.fn()
    stub(installUpdate, Promise.resolve(ALLOW))
    mounted = mountComponent(OverlayToasts, props())
    await mounted.settle()
    onReleased!(batch(['toast']))
    await mounted.settle()
    expect(mounted.text()).toContain(HELD)
    const button = dismissButtons(mounted)
    expect(button).toHaveLength(1)
    expect(className(button[0]!)).toContain('focus-ring')
    expect(className(button[0]!)).toContain('no-drag')
    expect(button[0]!.props.type).toBe('button')
    button[0]!.props.onClick()
    await mounted.settle()
    expect(mounted.text()).not.toContain(HELD)
  })

  it('keeps the focus ring when the released batch also carries sound or a coach cue', async () => {
    installUpdate = vi.fn()
    stub(installUpdate, Promise.resolve(ALLOW))
    mounted = mountComponent(OverlayToasts, props())
    await mounted.settle()
    for (const channels of [
      ['toast', 'sound'],
      ['toast', 'coachCue']
    ] as const) {
      onReleased!(batch([...channels]))
      await mounted.settle()
      expect(mounted.text()).toContain(HELD)
      expect(className(dismissButtons(mounted)[0]!)).toContain('focus-ring')
      dismissButtons(mounted)[0]!.props.onClick()
      await mounted.settle()
    }
  })

  it('gives both Dismiss buttons a focus ring when restart and quiet are showing', async () => {
    await showRestart(false)
    onReleased!(batch(['toast', 'spokenReply']))
    await mounted.settle()
    const buttons = dismissButtons(mounted)
    expect(buttons).toHaveLength(2)
    for (const button of buttons) {
      expect(className(button)).toContain('focus-ring')
      expect(className(button)).toContain('no-drag')
      expect(button.props.type).toBe('button')
    }
  })

  it('does not show a quiet Dismiss for a batch that is not a toast release', async () => {
    installUpdate = vi.fn()
    stub(installUpdate, Promise.resolve(ALLOW))
    mounted = mountComponent(OverlayToasts, props())
    await mounted.settle()
    for (const channels of [[], ['sound'], ['toast', 'proactiveSuggestion'], ['toast', 'autoAnswerCard']] as const) {
      onReleased!(batch([...channels]))
      await mounted.settle()
      expect(mounted.text()).not.toContain(HELD)
      expect(dismissButtons(mounted)).toHaveLength(0)
    }
    onReleased!(batch(['toast']))
    await mounted.settle()
    expect(className(dismissButtons(mounted)[0]!)).toContain('focus-ring')
  })

  it('ignores a malformed quiet batch instead of throwing', async () => {
    installUpdate = vi.fn()
    stub(installUpdate, Promise.resolve(ALLOW))
    mounted = mountComponent(OverlayToasts, props())
    await mounted.settle()
    const bad = [null, undefined, {}, { channels: null }, { channels: 'toast' }, { channels: [1] }]
    for (const value of bad) {
      expect(() => onReleased!(value as QuietDeferredBatch)).not.toThrow()
    }
    await mounted.settle()
    expect(mounted.text()).not.toContain(HELD)
    onReleased!(batch(['toast']))
    await mounted.settle()
    expect(className(dismissButtons(mounted)[0]!)).toContain('focus-ring')
  })

  it('drops a quiet batch that arrives after unmount', async () => {
    installUpdate = vi.fn()
    stub(installUpdate, Promise.resolve(ALLOW))
    mounted = mountComponent(OverlayToasts, props())
    await mounted.settle()
    const release = onReleased!
    mounted.unmount()
    expect(() => release(batch(['toast']))).not.toThrow()
    mounted = mountComponent(OverlayToasts, props())
    await mounted.settle()
    expect(mounted.text()).not.toContain(HELD)
    onReleased!(batch(['toast']))
    await mounted.settle()
    expect(className(dismissButtons(mounted)[0]!)).toContain('focus-ring')
  })

  it('uses the shared focus ring, which stays an outline under reduced motion and forced colors', async () => {
    await showRestart(true)
    expect(className(dismissButtons(mounted)[0]!)).toContain('focus-ring')
    const base = readFileSync(new URL('../styles/base.css', import.meta.url), 'utf8')
    const motion = readFileSync(new URL('../styles/overlay-motion.css', import.meta.url), 'utf8')
    const tokens = readFileSync(new URL('../tokens.css', import.meta.url), 'utf8')
    const ringAt = base.indexOf('.focus-ring:focus-visible')
    const ring = base.slice(ringAt, base.indexOf('}', ringAt))
    expect(ring).toMatch(/outline:\s*2px solid var\(--color-focus\)/)
    const reduced = motion.slice(motion.indexOf('@media (prefers-reduced-motion: reduce)'))
    expect(reduced).not.toMatch(/\.focus-ring[^{]*\{[^}]*outline:\s*none/)
    const forced = tokens.slice(tokens.indexOf('forced-colors: active'))
    expect(forced).toMatch(/\.focus-ring:focus-visible/)
    expect(forced).toMatch(/outline:\s*2px solid Highlight/)
  })
})
