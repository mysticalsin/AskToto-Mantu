import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mountComponent } from '../../test-helpers/hook-runtime'
import { IDLE_SESSION } from '../../lib/meeting-session'
import { useGlobalHotkeys } from './useGlobalHotkeys'

vi.mock('../../lib/keys', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/keys')>()),
  isWindows: false,
  isLinux: false,
  isMac: true
}))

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

const toto = {
  quitFlushDone: vi.fn(),
  toggle: vi.fn(async () => {}),
  hide: vi.fn(async () => {}),
  windowMode: vi.fn(async () => {}),
  onHotkey: vi.fn(() => () => {}),
  onUpdateReady: vi.fn(() => () => {}),
  onUpdateProgress: vi.fn(() => () => {}),
  focusOverlayForTyping: vi.fn(async () => {})
}

function installWindow(): { dispatch: (event: Record<string, unknown>) => void } {
  const listeners = new Set<(event: Record<string, unknown>) => void>()
  const win = {
    toto,
    addEventListener: (_type: string, fn: (event: Record<string, unknown>) => void) => {
      listeners.add(fn)
    },
    removeEventListener: (_type: string, fn: (event: Record<string, unknown>) => void) => {
      listeners.delete(fn)
    },
    setTimeout: (...args: Parameters<typeof setTimeout>) => globalThis.setTimeout(...args),
    clearTimeout: (...args: Parameters<typeof clearTimeout>) => globalThis.clearTimeout(...args)
  }
  Object.assign(globalThis, {
    window: win,
    document: { activeElement: null as { tagName?: string; blur?: () => void } | null }
  })
  return {
    dispatch: (event) => listeners.forEach((fn) => fn(event))
  }
}

async function flush(): Promise<void> {
  for (let i = 0; i < 30; i += 1) await Promise.resolve()
}

function deps(over: Record<string, unknown> = {}): HotkeyInput {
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
    setUpdateReady: vi.fn(),
    ...over
  } as HotkeyInput
}

let mounted: { unmount(): void } | null = null

function mount(over: Record<string, unknown> = {}): Hotkeys {
  mounted?.unmount()
  api.current = null
  mounted = mountComponent(Probe as never, { input: deps(over) } as never)
  if (!api.current) throw new Error('hotkey hook did not render')
  return api.current
}

describe('useGlobalHotkeys', () => {
  it('flushes quit before an onboarding gate can block the other hotkeys', async () => {
    const flushLiveMeeting = vi.fn(async () => {})
    const toggleListen = vi.fn()
    const hotkeys = mount({ settings: null, flushLiveMeeting, toggleListen })
    hotkeys.handlersRef.current('quit-flush')
    await flush()
    expect(flushLiveMeeting).toHaveBeenCalledOnce()
    expect(toto.quitFlushDone).toHaveBeenCalledOnce()
    hotkeys.handlersRef.current('toggle-listen')
    expect(toggleListen).not.toHaveBeenCalled()
  })
  let dispatch: (event: Record<string, unknown>) => void

  beforeEach(() => {
    toto.quitFlushDone.mockClear()
    toto.toggle.mockClear()
    toto.hide.mockClear()
    toto.focusOverlayForTyping.mockReset()
    toto.focusOverlayForTyping.mockImplementation(async () => {})
    dispatch = installWindow().dispatch
  })

  it('acknowledges quit-flush after a live flush, including one that rejects mid-save', async () => {
    let release: (() => void) | undefined
    const flushLiveMeeting = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          release = resolve
        })
    )
    const hotkeys = mount({ flushLiveMeeting })
    hotkeys.handlersRef.current('quit-flush')
    await flush()
    expect(flushLiveMeeting).toHaveBeenCalledOnce()
    expect(toto.quitFlushDone).not.toHaveBeenCalled()
    release?.()
    await flush()
    expect(toto.quitFlushDone).toHaveBeenCalledOnce()

    toto.quitFlushDone.mockClear()
    const failing = vi.fn(async () => {
      throw new Error('save failed')
    })
    const again = mount({ flushLiveMeeting: failing })
    again.handlersRef.current('quit-flush')
    await flush()
    expect(failing).toHaveBeenCalledOnce()
    expect(toto.quitFlushDone).toHaveBeenCalledOnce()
  })

  it('does not open a command panel, and Ask still focuses the composer and reveals the dock', async () => {
    const setView = vi.fn()
    const setFocusSignal = vi.fn()
    const setCollapsed = vi.fn()
    const dispatchAutoHide = vi.fn()
    const setRightEdgeDockDismissed = vi.fn()
    const hotkeys = mount({
      setView,
      setFocusSignal,
      setCollapsed,
      dispatchAutoHide,
      setRightEdgeDockDismissed,
      rightEdgePresentation: true,
      listen: { listening: true, lines: [] }
    })
    hotkeys.handlersRef.current('metis-command' as never)
    expect(setView).not.toHaveBeenCalled()
    expect(setCollapsed).not.toHaveBeenCalled()
    expect(setFocusSignal).not.toHaveBeenCalled()
    expect(dispatchAutoHide).not.toHaveBeenCalled()
    expect(setRightEdgeDockDismissed).not.toHaveBeenCalled()
    hotkeys.handlersRef.current('ask')
    await flush()
    expect(toto.focusOverlayForTyping).toHaveBeenCalledOnce()
    expect(setView).toHaveBeenCalledWith('copilot')
    expect(setCollapsed).toHaveBeenCalledWith(false)
    expect(setFocusSignal).toHaveBeenCalledOnce()
    expect(dispatchAutoHide).toHaveBeenCalledWith({ type: 'reveal-now' })
    expect(setRightEdgeDockDismissed).toHaveBeenCalledWith(false)
  })

  it('activates the overlay before focusing Ask, and a cancelled review does not', async () => {
    let release: (() => void) | undefined
    toto.focusOverlayForTyping.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          release = resolve
        })
    )
    const setFocusSignal = vi.fn()
    const setView = vi.fn()
    const hotkeys = mount({ setFocusSignal, setView })
    hotkeys.handlersRef.current('ask')
    expect(toto.focusOverlayForTyping).toHaveBeenCalledOnce()
    expect(setFocusSignal).not.toHaveBeenCalled()
    expect(setView).not.toHaveBeenCalled()
    release?.()
    await flush()
    expect(setView).toHaveBeenCalledWith('answer')
    expect(setFocusSignal).toHaveBeenCalledOnce()

    toto.focusOverlayForTyping.mockClear()
    setFocusSignal.mockClear()
    const blocked = mount({ setFocusSignal, guardReviewNav: () => undefined })
    blocked.handlersRef.current('ask')
    await flush()
    expect(toto.focusOverlayForTyping).not.toHaveBeenCalled()
    expect(setFocusSignal).not.toHaveBeenCalled()
  })

  it('still focuses Ask when the key-window request fails', async () => {
    toto.focusOverlayForTyping.mockImplementation(async () => {
      throw new Error('ipc')
    })
    const setFocusSignal = vi.fn()
    const setView = vi.fn()
    const hotkeys = mount({ setFocusSignal, setView, listen: { listening: true, lines: [] } })
    hotkeys.handlersRef.current('ask')
    await flush()
    expect(toto.focusOverlayForTyping).toHaveBeenCalledOnce()
    expect(setView).toHaveBeenCalledWith('copilot')
    expect(setFocusSignal).toHaveBeenCalledOnce()
  })

  it('blocks meeting hotkeys during onboarding and sign-in, and still hides or opens settings', () => {
    const toggleListen = vi.fn()
    const onboarding = mount({ settings: null, toggleListen })
    onboarding.handlersRef.current('toggle-listen')
    onboarding.handlersRef.current('ask')
    expect(toggleListen).not.toHaveBeenCalled()
    expect(toto.focusOverlayForTyping).not.toHaveBeenCalled()
    onboarding.handlersRef.current('hide')
    expect(toto.toggle).toHaveBeenCalledOnce()

    toto.toggle.mockClear()
    const openSettingsDefault = vi.fn()
    const toggleAgain = vi.fn()
    const signedOut = mount({
      settings: { onboardingDone: true, microsoftAuth: 'required' },
      auth: { status: { configured: true, enforced: true, signedIn: false } },
      toggleListen: toggleAgain,
      openSettingsDefault
    })
    toto.focusOverlayForTyping.mockClear()
    signedOut.handlersRef.current('toggle-listen')
    signedOut.handlersRef.current('capture')
    signedOut.handlersRef.current('ask')
    expect(toggleAgain).not.toHaveBeenCalled()
    expect(toto.focusOverlayForTyping).not.toHaveBeenCalled()
    signedOut.handlersRef.current('hide')
    expect(toto.toggle).toHaveBeenCalledOnce()
    signedOut.handlersRef.current('settings')
    expect(openSettingsDefault).toHaveBeenCalledOnce()
  })

  it('blocks meeting hotkeys when a skipped seat is still signed out', () => {
    const toggleListen = vi.fn()
    const capture = vi.fn()
    const hotkeys = mount({
      settings: { onboardingDone: true, microsoftAuth: 'skipped' },
      auth: { status: { configured: true, enforced: true, signedIn: false } },
      toggleListen,
      capture
    })
    hotkeys.handlersRef.current('toggle-listen')
    hotkeys.handlersRef.current('capture')
    expect(toggleListen).not.toHaveBeenCalled()
    expect(capture).not.toHaveBeenCalled()
    hotkeys.handlersRef.current('hide')
    expect(toto.toggle).toHaveBeenCalledOnce()
  })

  it('ignores the settings shortcut when settings is already the view', () => {
    const openSettingsDefault = vi.fn()
    mount({ viewRef: { current: 'settings' }, openSettingsDefault })
    dispatch({
      key: ',',
      metaKey: true,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      isComposing: false,
      preventDefault: () => {}
    })
    expect(openSettingsDefault).not.toHaveBeenCalled()
    const open = vi.fn()
    mount({ viewRef: { current: 'answer' }, openSettingsDefault: open })
    dispatch({
      key: ',',
      metaKey: true,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      isComposing: false,
      preventDefault: () => {}
    })
    expect(open).toHaveBeenCalledOnce()
  })

  it('walks Escape from reader to settings to panel to the right edge, then hide', async () => {
    const hideRightEdgeReader = vi.fn()
    const unminimize = vi.fn()
    const reader = mount({ rightEdgeReaderShown: true, hideRightEdgeReader, unminimize, minimized: true })
    reader.escapeRef.current()
    await flush()
    expect(hideRightEdgeReader).toHaveBeenCalledOnce()
    expect(unminimize).not.toHaveBeenCalled()

    const expand = vi.fn()
    const minimized = mount({ minimized: true, unminimize: expand, rightEdgeReaderShown: false })
    minimized.escapeRef.current()
    await flush()
    expect(expand).toHaveBeenCalledOnce()

    const setView = vi.fn()
    const settings = mount({ view: 'settings', minimized: false, setView, collapsed: false })
    settings.escapeRef.current()
    await flush()
    expect(setView).toHaveBeenCalledWith('answer')

    const setCollapsed = vi.fn()
    const panel = mount({ view: 'answer', collapsed: false, minimized: false, setCollapsed })
    panel.escapeRef.current()
    await flush()
    expect(setCollapsed).toHaveBeenCalledWith(true)

    const closeRightEdgeDock = vi.fn()
    const edge = mount({
      view: 'answer',
      collapsed: true,
      minimized: false,
      rightEdgePresentation: true,
      closeRightEdgeDock
    })
    edge.escapeRef.current()
    await flush()
    expect(closeRightEdgeDock).toHaveBeenCalledOnce()
    expect(toto.hide).not.toHaveBeenCalled()

    const idle = mount({
      view: 'answer',
      collapsed: true,
      minimized: false,
      rightEdgePresentation: false
    })
    idle.escapeRef.current()
    await flush()
    expect(toto.hide).toHaveBeenCalledOnce()
  })

  it('stops a stream before blur, and a composing Escape does not hide', async () => {
    const onStop = vi.fn()
    const streaming = mount({
      ask: { answer: { streaming: true }, cancel: vi.fn(() => null), clear: vi.fn() },
      onStop,
      collapsed: true
    })
    streaming.escapeRef.current()
    await flush()
    expect(onStop).toHaveBeenCalledOnce()
    expect(toto.hide).not.toHaveBeenCalled()

    const blur = vi.fn()
    Object.assign(document, { activeElement: { tagName: 'INPUT', blur } })
    const typing = mount({ collapsed: true, view: 'answer' })
    typing.escapeRef.current()
    await flush()
    expect(blur).toHaveBeenCalledOnce()
    expect(toto.hide).not.toHaveBeenCalled()
    Object.assign(document, { activeElement: null })

    const hide = mount({ collapsed: true, view: 'answer', rightEdgePresentation: false })
    dispatch({ key: 'Escape', isComposing: true, keyCode: 229, preventDefault: () => {} })
    await flush()
    expect(toto.hide).not.toHaveBeenCalled()
    dispatch({ key: 'Escape', isComposing: false, keyCode: 27, preventDefault: () => {} })
    await flush()
    expect(toto.hide).toHaveBeenCalledOnce()
    expect(hide.escapeRef.current).toEqual(expect.any(Function))
  })

  it('keeps Review open when the leave is cancelled, and skips an empty transcript', async () => {
    const setView = vi.fn()
    const persist = vi.fn(async () => {})
    const cancelled = mount({
      view: 'review',
      minimized: false,
      collapsed: true,
      confirmReviewNavigation: vi.fn(async () => false),
      setView,
      persistAndRetireLiveMeeting: persist,
      listen: { listening: false, lines: [{ text: 'hello' }] }
    })
    cancelled.escapeRef.current()
    await flush()
    expect(setView).not.toHaveBeenCalled()
    expect(persist).not.toHaveBeenCalled()

    const setViewAfter = vi.fn()
    const emptyPersist = vi.fn(async () => {})
    const empty = mount({
      view: 'review',
      minimized: false,
      collapsed: true,
      setView: setViewAfter,
      persistAndRetireLiveMeeting: emptyPersist,
      listen: { listening: false, lines: [] }
    })
    empty.escapeRef.current()
    await flush()
    expect(emptyPersist).not.toHaveBeenCalled()
    expect(setViewAfter).toHaveBeenCalledWith('answer')

    const blankPersist = vi.fn(async () => {})
    const blank = mount({
      view: 'review',
      minimized: false,
      collapsed: true,
      persistAndRetireLiveMeeting: blankPersist,
      listen: { listening: false, lines: [{ text: '   ' }] }
    })
    blank.escapeRef.current()
    await flush()
    expect(blankPersist).toHaveBeenCalledOnce()
  })

  it('opens history from the home shortcut and stays closed until onboarding is done', () => {
    const setView = vi.fn()
    const setCollapsed = vi.fn()
    const ready = mount({ setView, setCollapsed })
    ready.handlersRef.current('home')
    expect(setView).toHaveBeenCalledWith('history')
    expect(setCollapsed).toHaveBeenCalledWith(false)

    setView.mockClear()
    const early = mount({ settings: { onboardingDone: false, microsoftAuth: 'skipped' }, setView })
    early.handlersRef.current('home')
    expect(setView).not.toHaveBeenCalled()
  })

  it('closes Today’s agenda on Escape even with a focused input and toggles closed on a second tray click', async () => {
    const setView = vi.fn()
    const setCollapsed = vi.fn()
    const blur = vi.fn()
    const origDoc = globalThis.document
    ;(globalThis as unknown as { document: { activeElement: { tagName: string; blur: () => void } } }).document = {
      activeElement: { tagName: 'INPUT', blur }
    }
    try {
      const open = mount({ view: 'agenda', viewRef: { current: 'agenda' }, collapsed: false, setView, setCollapsed })
      open.escapeRef.current()
      await flush()
      expect(blur).toHaveBeenCalledOnce()
      expect(setView).toHaveBeenCalledWith('answer')

      setView.mockClear()
      open.handlersRef.current('agenda')
      expect(setView).toHaveBeenCalledWith('answer')
    } finally {
      ;(globalThis as unknown as { document: typeof origDoc }).document = origDoc
    }
  })

  it('acks quit-flush when the save rejects with a non-Error, and ignores an unknown action', async () => {
    const failing = vi.fn(async () => {
      throw 'disk full'
    })
    const toggleListen = vi.fn()
    const hotkeys = mount({ flushLiveMeeting: failing, toggleListen })
    hotkeys.handlersRef.current('quit-flush')
    await flush()
    expect(toto.quitFlushDone).toHaveBeenCalledOnce()
    hotkeys.handlersRef.current('not-a-command' as 'hide')
    expect(toggleListen).not.toHaveBeenCalled()
    expect(toto.toggle).not.toHaveBeenCalled()
  })

  it('gives active Speak to Text highest priority on Escape before stream stop, blur, or hide', async () => {
    const cancelSpeak = vi.fn(() => true)
    const onStop = vi.fn()
    const blur = vi.fn()
    ;(document as unknown as { activeElement: unknown }).activeElement = { tagName: 'INPUT', blur }
    const hotkeys = mount({
      cancelSpeakToWriteRef: { current: cancelSpeak },
      ask: { answer: { streaming: true }, cancel: vi.fn(() => null), clear: vi.fn() },
      onStop
    })
    hotkeys.escapeRef.current()
    await flush()
    expect(cancelSpeak).toHaveBeenCalledOnce()
    expect(onStop).not.toHaveBeenCalled()
    expect(blur).not.toHaveBeenCalled()
    expect(toto.hide).not.toHaveBeenCalled()
  })
})
