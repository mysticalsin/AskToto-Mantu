import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mountComponent } from '../../test-helpers/hook-runtime'
import { IDLE_SESSION } from '../../lib/meeting-session'
import { useGlobalHotkeys } from './useGlobalHotkeys'

vi.mock('../../lib/keys', () => ({ isWindows: true, isMac: false }))
vi.mock('react', async (original) =>
  (await import('../../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)

type Hotkeys = ReturnType<typeof useGlobalHotkeys>
type HotkeyInput = Parameters<typeof useGlobalHotkeys>[0]

const api: { current: Hotkeys | null } = { current: null }

function Probe({ input }: { input: HotkeyInput }): null {
  api.current = useGlobalHotkeys(input)
  return null
}

function installWindow(): { dispatch: (event: Record<string, unknown>) => void } {
  const listeners = new Set<(event: Record<string, unknown>) => void>()
  const win = {
    toto: {
      quitFlushDone: vi.fn(),
      toggle: vi.fn(async () => {}),
      hide: vi.fn(async () => {}),
      windowMode: vi.fn(async () => {}),
      onHotkey: vi.fn(() => () => {}),
      onUpdateReady: vi.fn(() => () => {}),
      onUpdateProgress: vi.fn(() => () => {})
    },
    addEventListener: (_type: string, fn: (event: Record<string, unknown>) => void) => {
      listeners.add(fn)
    },
    removeEventListener: (_type: string, fn: (event: Record<string, unknown>) => void) => {
      listeners.delete(fn)
    }
  }
  Object.assign(globalThis, { window: win, document: { activeElement: null } })
  return { dispatch: (event) => listeners.forEach((fn) => fn(event)) }
}

function input(): HotkeyInput {
  return {
    flushLiveMeeting: vi.fn(async () => {}),
    settings: { onboardingDone: true, microsoftAuth: 'skipped' },
    auth: { status: { configured: false, enforced: false, signedIn: true } },
    minimized: false,
    unminimize: vi.fn(),
    guardReviewNav: (proceed: () => void) => proceed(),
    setView: vi.fn(),
    listen: { listening: false, lines: [] },
    setCollapsed: vi.fn(),
    setFocusSignal: vi.fn(),
    rightEdgePresentation: false,
    setRightEdgeReaderRequest: vi.fn(),
    rightEdgeDismissalLockRef: { current: 'open' },
    setRightEdgeDockDismissed: vi.fn(),
    dispatchAutoHide: vi.fn(),
    reset: vi.fn(),
    toggleListen: vi.fn(),
    capture: vi.fn(),
    factCheck: vi.fn(),
    whatNext: vi.fn(),
    onQuickAction: vi.fn(),
    spotlightRef: vi.fn(),
    openSettingsDefault: vi.fn(),
    ask: { answer: null, cancel: vi.fn(() => null), clear: vi.fn() },
    recap: { cancel: vi.fn(() => null), clear: vi.fn() },
    suggest: { answer: null, clear: vi.fn() },
    onStop: vi.fn(),
    rightEdgeReaderShown: false,
    hideRightEdgeReader: vi.fn(),
    view: 'answer',
    confirmReviewNavigation: vi.fn(async () => true),
    pastMeeting: null,
    meetingSessionRef: { current: IDLE_SESSION },
    persistAndRetireLiveMeeting: vi.fn(async () => {}),
    liveRecapTargetRef: { current: null },
    setPastMeeting: vi.fn(),
    closeRightEdgeDock: vi.fn(),
    collapsed: true,
    viewRef: { current: 'answer' },
    setUpdateReady: vi.fn()
  } as HotkeyInput
}

describe('useGlobalHotkeys on Windows', () => {
  let dispatch: (event: Record<string, unknown>) => void
  let openSettings: ReturnType<typeof vi.fn>

  beforeEach(() => {
    dispatch = installWindow().dispatch
    openSettings = vi.fn()
    api.current = null
    mountComponent(
      Probe as never,
      {
        input: { ...input(), openSettingsDefault: openSettings, viewRef: { current: 'answer' } }
      } as never
    )
  })

  it('opens Settings on Control-Comma and ignores Command-Comma', () => {
    dispatch({
      key: ',',
      metaKey: true,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      isComposing: false,
      preventDefault: () => {}
    })
    expect(openSettings).not.toHaveBeenCalled()
    dispatch({
      key: ',',
      metaKey: false,
      ctrlKey: true,
      altKey: false,
      shiftKey: false,
      isComposing: false,
      preventDefault: () => {}
    })
    expect(openSettings).toHaveBeenCalledOnce()
  })

  it('ignores Control-Comma while an IME composition owns the comma key', () => {
    dispatch({
      key: ',',
      metaKey: false,
      ctrlKey: true,
      altKey: false,
      shiftKey: false,
      isComposing: true,
      preventDefault: () => {}
    })
    expect(openSettings).not.toHaveBeenCalled()
  })
})
