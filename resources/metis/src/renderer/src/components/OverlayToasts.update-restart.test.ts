import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { UpdateInstallResult } from '@shared/update-lifecycle'
import { UPDATE_DEFERRED_COPY } from '@shared/update-lifecycle'
import { readModuleSource } from '../../../test-helpers/module-source'
import { deferred, mountComponent, textOf } from '../test-helpers/hook-runtime'
import { CrashCard } from '../features/feedback/CrashCard'
import { OverlayToasts, type OverlayToastsProps } from './OverlayToasts'
import { UpdateReadyToast } from './UpdateReadyToast'

function readAppSurface(): string {
  const parts = ['AppGates', 'useOverlayChrome', 'useGlobalHotkeys', 'BarContainer']
  return parts
    .map((name) => readModuleSource(__dirname, `../features/bar/${name}`).text)
    .concat(readModuleSource(__dirname, '../App').text)
    .join('\n')
    .replace(/\r\n/g, '\n')
}

vi.mock('react', async (original) =>
  (await import('../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)

const NOT_READY = 'The update is not ready to install yet.'
const INSTALL_FAILED = 'The update could not be installed.'
const RECEIPT_FAILED = 'Métis could not prepare the update, so nothing was installed.'
const NOT_SIGNED_IN = 'Sign in to Métis to install the update.'

describe('the update toast Restart reports its outcome', () => {
  const overlay = readModuleSource(__dirname, './OverlayToasts').text
  const app = readAppSurface()

  it('OverlayToasts owns the install call and shows the one-sentence outcome', () => {
    expect(overlay).toMatch(/\.installUpdate\(\)/)
    expect(overlay).toMatch(/updateInstallOutcomeMessage\(/)
    expect(overlay).toMatch(/role="status"[\s\S]*\{restartNotice\}|\{restartNotice\}[\s\S]*role="status"/)
  })

  it('App no longer fires and forgets the install', () => {
    expect(app).not.toMatch(/void window\.toto\.installUpdate\(\)/)
    expect(app).not.toContain('onRestartForUpdate')
  })
})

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

function stubBridge(installUpdate: ReturnType<typeof vi.fn>): void {
  const allow = {
    toast: 'allow',
    sound: 'allow',
    proactiveSuggestion: 'allow',
    autoAnswerCard: 'allow',
    coachCue: 'allow'
  }
  vi.stubGlobal('window', {
    addEventListener: () => {},
    removeEventListener: () => {},
    toto: {
      installUpdate,
      getQuietPolicy: () => Promise.resolve(allow),
      onSettingsChanged: () => () => {},
      onQuietPolicyChanged: () => () => {},
      onQuietOutputReleased: () => () => {},
      quietOutputOffer: () => Promise.resolve(),
      getShortcutFailures: () => Promise.resolve([]),
      onShortcutFailures: () => () => {}
    }
  })
}

describe('OverlayToasts restart notice', () => {
  let installUpdate: ReturnType<typeof vi.fn>
  let mounted: ReturnType<typeof mountComponent>

  beforeEach(() => {
    installUpdate = vi.fn()
    stubBridge(installUpdate)
    mounted = mountComponent(OverlayToasts, overlayProps())
  })

  afterEach(() => {
    mounted.unmount()
    vi.unstubAllGlobals()
  })

  function pressRestart(): void {
    const toast = mounted.byType(UpdateReadyToast)
    expect(toast).toHaveLength(1)
    toast[0]!.props.onRestart()
  }

  function pressDismiss(): void {
    const button = mounted.all().find((e) => e.type === 'button' && textOf(e) === 'Dismiss')
    expect(button).toBeDefined()
    button!.props.onClick()
  }

  async function showAndDismiss(result: UpdateInstallResult, sentence: string): Promise<void> {
    installUpdate.mockResolvedValue(result)
    pressRestart()
    await mounted.settle()
    expect(mounted.text()).toContain(sentence)
    pressDismiss()
    await mounted.settle()
    expect(mounted.text()).not.toContain(sentence)
  }

  it('shows the not-ready sentence and Dismiss clears it', async () => {
    await showAndDismiss({ installed: false, reason: 'not-ready' }, NOT_READY)
  })

  it('shows the install-failed sentence and Dismiss clears it', async () => {
    await showAndDismiss({ installed: false, reason: 'install-failed' }, INSTALL_FAILED)
  })

  it('shows the receipt-failed sentence and Dismiss clears it', async () => {
    await showAndDismiss({ installed: false, reason: 'receipt-failed' }, RECEIPT_FAILED)
  })

  it('shows the not-signed-in sentence and Dismiss clears it', async () => {
    await showAndDismiss({ installed: false, reason: 'not-signed-in' }, NOT_SIGNED_IN)
  })

  it('shows the deferred sentence and Dismiss clears it', async () => {
    await showAndDismiss({ installed: false, deferred: ['meeting'] }, UPDATE_DEFERRED_COPY)
  })

  it('shows the failed-install sentence when installUpdate rejects', async () => {
    installUpdate.mockRejectedValue(new Error('bridge-rejected'))
    pressRestart()
    await mounted.settle()
    expect(mounted.text()).toContain(INSTALL_FAILED)
    expect(mounted.text()).not.toContain('bridge-rejected')
    pressDismiss()
    await mounted.settle()
    expect(mounted.text()).not.toContain(INSTALL_FAILED)
  })

  it('shows the failed-install sentence when the install result is missing', async () => {
    installUpdate.mockResolvedValue(undefined)
    pressRestart()
    await mounted.settle()
    expect(mounted.text()).toContain(INSTALL_FAILED)
    pressDismiss()
    await mounted.settle()
    expect(mounted.text()).not.toContain(INSTALL_FAILED)
  })

  it('shows no notice when the relaunch begins, including after a failed attempt', async () => {
    installUpdate.mockResolvedValueOnce({ installed: false, reason: 'not-ready' })
    pressRestart()
    await mounted.settle()
    expect(mounted.text()).toContain(NOT_READY)
    installUpdate.mockResolvedValueOnce({ installed: true })
    pressRestart()
    await mounted.settle()
    expect(mounted.text()).not.toContain(NOT_READY)
    const dismiss = mounted.all().filter((e) => e.type === 'button' && textOf(e) === 'Dismiss')
    expect(dismiss).toHaveLength(0)
  })

  it('ignores a second restart while the first install call is still running', async () => {
    const gate = deferred<UpdateInstallResult>()
    installUpdate.mockImplementation(() => gate.promise)
    pressRestart()
    pressRestart()
    expect(installUpdate).toHaveBeenCalledTimes(1)
    gate.resolve({ installed: false, reason: 'receipt-failed' })
    await mounted.settle()
    expect(mounted.text()).toContain(RECEIPT_FAILED)
  })

  it('starts a new install after the previous one has settled', async () => {
    installUpdate.mockResolvedValueOnce({ installed: false, reason: 'not-ready' })
    pressRestart()
    await mounted.settle()
    installUpdate.mockResolvedValueOnce({ installed: false, reason: 'not-signed-in' })
    pressRestart()
    await mounted.settle()
    expect(installUpdate).toHaveBeenCalledTimes(2)
    expect(mounted.text()).toContain(NOT_SIGNED_IN)
    expect(mounted.text()).not.toContain(NOT_READY)
  })

  it('reports a failed install when installUpdate throws before returning a promise', async () => {
    installUpdate.mockImplementation(() => {
      throw new Error('bridge-missing')
    })
    expect(() => pressRestart()).not.toThrow()
    await mounted.settle()
    expect(mounted.text()).toContain(INSTALL_FAILED)
    expect(mounted.text()).not.toContain('bridge-missing')
    installUpdate.mockResolvedValue({ installed: false, reason: 'not-signed-in' })
    pressRestart()
    await mounted.settle()
    expect(mounted.text()).toContain(NOT_SIGNED_IN)
  })

  it('does not surface a result that arrives after the toast unmounts', async () => {
    const gate = deferred<UpdateInstallResult>()
    installUpdate.mockImplementation(() => gate.promise)
    pressRestart()
    mounted.unmount()
    gate.resolve({ installed: false, reason: 'not-ready' })
    await mounted.settle()
    mounted.update({})
    expect(mounted.text()).not.toContain(NOT_READY)
  })

  it('does not surface a rejection that arrives after the toast unmounts', async () => {
    const gate = deferred<UpdateInstallResult>()
    installUpdate.mockImplementation(() => gate.promise)
    pressRestart()
    mounted.unmount()
    gate.reject(new Error('bridge-rejected'))
    await mounted.settle()
    mounted.update({})
    expect(mounted.text()).not.toContain(INSTALL_FAILED)
    expect(mounted.text()).not.toContain('bridge-rejected')
  })

  it('allows another restart after a rejected install', async () => {
    installUpdate.mockRejectedValueOnce(new Error('bridge-rejected'))
    pressRestart()
    await mounted.settle()
    expect(mounted.text()).toContain(INSTALL_FAILED)
    expect(mounted.text()).not.toContain('bridge-rejected')
    installUpdate.mockResolvedValueOnce({ installed: false, reason: 'not-signed-in' })
    pressRestart()
    await mounted.settle()
    expect(installUpdate).toHaveBeenCalledTimes(2)
    expect(mounted.text()).toContain(NOT_SIGNED_IN)
  })
})

interface DictationSnap {
  revision: number
  state: string
  message: null
  enabled: boolean
  shortcut: 'running'
}

function dictationSnap(revision: number, state: string): DictationSnap {
  return { revision, state, message: null, enabled: true, shortcut: 'running' }
}

function captureOf(view: ReturnType<typeof mountComponent>): boolean {
  return view.one((el) => el.type === CrashCard, 'card').props.captureActive === true
}

function quietToto(extra: Record<string, unknown>): Record<string, unknown> {
  return {
    installUpdate: vi.fn(),
    getQuietPolicy: () =>
      Promise.resolve({
        toast: 'allow',
        sound: 'allow',
        proactiveSuggestion: 'allow',
        autoAnswerCard: 'allow',
        coachCue: 'allow'
      }),
    onSettingsChanged: () => () => {},
    onQuietPolicyChanged: () => () => {},
    onQuietOutputReleased: () => () => {},
    quietOutputOffer: () => Promise.resolve(),
    getShortcutFailures: () => Promise.resolve([]),
    onShortcutFailures: () => () => {},
    feedbackCrashAck: extra.feedbackCrashAck,
    dictationStatus: extra.dictationStatus
  }
}

describe('OverlayToasts counts dictation as capture', () => {
  const listeners = new Set<(status: DictationSnap) => void>()
  const ack = vi.fn(async () => ({ ok: true }))

  function mountListening(snapshot: DictationSnap): ReturnType<typeof mountComponent> {
    vi.stubGlobal('window', {
      addEventListener() {},
      removeEventListener() {},
      toto: quietToto({
        feedbackCrashAck: ack,
        dictationStatus: {
          getState: async () => snapshot,
          onState(cb: (status: DictationSnap) => void) {
            listeners.add(cb)
            return () => listeners.delete(cb)
          }
        }
      })
    })
    return mountComponent(OverlayToasts, {
      ...overlayProps(),
      listening: false,
      admitting: false,
      capturing: false,
      updateReady: { open: false }
    })
  }

  afterEach(() => {
    listeners.clear()
    ack.mockClear()
    vi.unstubAllGlobals()
  })

  it('treats listening dictation as capture and idle dictation as idle', async () => {
    let snapshot = dictationSnap(1, 'listening')
    const view = mountListening(snapshot)
    await view.settle()
    expect(captureOf(view)).toBe(true)
    expect(ack).not.toHaveBeenCalled()
    snapshot = dictationSnap(2, 'idle')
    for (const listener of listeners) listener(snapshot)
    await view.settle()
    expect(captureOf(view)).toBe(false)
    view.unmount()
  })

  it('ignores a late dictation snapshot older than one already applied', async () => {
    const view = mountListening(dictationSnap(2, 'listening'))
    await view.settle()
    expect(captureOf(view)).toBe(true)
    for (const listener of listeners) listener(dictationSnap(1, 'idle'))
    await view.settle()
    expect(captureOf(view)).toBe(true)
    for (const listener of listeners) listener(dictationSnap(3, 'idle'))
    await view.settle()
    expect(captureOf(view)).toBe(false)
    view.unmount()
  })

  it('stays capturing until the first snapshot, and a null snapshot does not release it', async () => {
    let resolveState: (value: DictationSnap | null) => void = () => undefined
    const pending = new Promise<DictationSnap | null>((resolve) => {
      resolveState = resolve
    })
    vi.stubGlobal('window', {
      addEventListener() {},
      removeEventListener() {},
      toto: quietToto({
        feedbackCrashAck: ack,
        dictationStatus: {
          getState: () => pending,
          onState(cb: (status: DictationSnap) => void) {
            listeners.add(cb)
            return () => listeners.delete(cb)
          }
        }
      })
    })
    const view = mountComponent(OverlayToasts, {
      ...overlayProps(),
      listening: false,
      admitting: false,
      capturing: false,
      updateReady: { open: false }
    })
    expect(captureOf(view)).toBe(true)
    resolveState(null)
    await view.settle()
    expect(captureOf(view)).toBe(true)
    for (const listener of listeners) listener(dictationSnap(3, 'off'))
    await view.settle()
    expect(captureOf(view)).toBe(false)
    view.unmount()
  })

  it('counts starting, thinking, and inserting as capture, then done and failed as idle', async () => {
    const view = mountListening(dictationSnap(1, 'starting'))
    await view.settle()
    expect(captureOf(view)).toBe(true)
    for (const state of ['thinking', 'inserting'] as const) {
      for (const listener of listeners) listener(dictationSnap(2, state))
      await view.settle()
      expect(captureOf(view)).toBe(true)
    }
    for (const state of ['done', 'failed'] as const) {
      for (const listener of listeners) listener(dictationSnap(3, state))
      await view.settle()
      expect(captureOf(view)).toBe(false)
    }
    view.unmount()
  })

  it('stays capturing when the dictation snapshot cannot be read', async () => {
    vi.stubGlobal('window', {
      addEventListener() {},
      removeEventListener() {},
      toto: quietToto({
        feedbackCrashAck: ack,
        dictationStatus: {
          getState: async () => {
            throw new Error('timeout')
          },
          onState(cb: (status: DictationSnap) => void) {
            listeners.add(cb)
            return () => listeners.delete(cb)
          }
        }
      })
    })
    const view = mountComponent(OverlayToasts, {
      ...overlayProps(),
      listening: false,
      admitting: false,
      capturing: false,
      updateReady: { open: false }
    })
    await view.settle()
    expect(captureOf(view)).toBe(true)
    expect(ack).not.toHaveBeenCalled()
    view.unmount()
  })
})
