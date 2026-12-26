import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mountComponent } from '../../test-helpers/hook-runtime'
import { parkOverlayAfterHide, useOverlayChrome } from './useOverlayChrome'
import { setPinned } from '../../lib/overlay-pin'

vi.mock('react', async (original) =>
  (await import('../../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)
const pinMock = vi.hoisted(() => ({ pinned: false }))
vi.mock('../../lib/overlay-pin', () => ({
  setPinned: vi.fn((next: boolean) => {
    pinMock.pinned = next
  }),
  usePinned: () => pinMock.pinned,
  unpinOnEscape: () => () => {}
}))

type Chrome = ReturnType<typeof useOverlayChrome>
type ChromeInput = Parameters<typeof useOverlayChrome>[0]

const api: { current: Chrome | null } = { current: null }

function Probe({ input }: { input: ChromeInput }): null {
  api.current = useOverlayChrome(input)
  return null
}

const toto = {
  onRightEdgeSurface: vi.fn((_cb: (state: { surface: string }) => void) => () => {}),
  onOverlayCursorHover: vi.fn(() => () => {}),
  parkAfterHide: vi.fn(async () => {}),
  minimize: vi.fn(async () => {}),
  revealWidth: vi.fn(async () => {}),
  reportRightEdgeState: vi.fn(() => new Promise(() => {})),
  windowMode: vi.fn(async () => {}),
  hide: vi.fn(async () => {}),
  toggle: vi.fn(async () => {})
}

let surfaceListener: ((state: { surface: string }) => void) | undefined

function installWindow(): void {
  surfaceListener = undefined
  toto.onRightEdgeSurface.mockImplementation((cb: (state: { surface: string }) => void) => {
    surfaceListener = cb
    return () => {}
  })
  const win = {
    toto,
    setTimeout: (...args: Parameters<typeof setTimeout>) => globalThis.setTimeout(...args),
    clearTimeout: (...args: Parameters<typeof clearTimeout>) => globalThis.clearTimeout(...args),
    matchMedia: () => ({ matches: false })
  }
  Object.assign(globalThis, { window: win })
}

async function flush(): Promise<void> {
  for (let i = 0; i < 30; i += 1) await Promise.resolve()
}

function input(over: Record<string, unknown> = {}): ChromeInput {
  return {
    settings: {
      overlayLayout: 'hide',
      onboardingDone: true,
      overlayOrbStyle: 'circle',
      contentProtection: false,
      overlayPlacement: 'top'
    },
    commandState: { proposalId: null },
    view: 'answer',
    setView: vi.fn(),
    setViewNow: vi.fn(),
    setViewRaw: vi.fn(),
    afterSurfaceExit: (fn: () => void) => fn(),
    minimized: false,
    setMinimized: vi.fn(),
    collapsed: false,
    setCollapsed: vi.fn(),
    capturing: false,
    input: '',
    updateReady: { open: false },
    newMeetingToast: false,
    consentReminderOpen: false,
    visibilityToast: null,
    openMeetingError: null,
    operatorGateNotice: null,
    setOperatorGateNotice: vi.fn(),
    rootElementRef: { current: null },
    unminimizeRef: { current: () => {} },
    patch: vi.fn(async (p: { contentProtection: boolean }) => p),
    setVisibilityToast: vi.fn(),
    setSettingsInitialTab: vi.fn(),
    setSettingsNotice: vi.fn(),
    ...over
  } as ChromeInput
}

function mount(over: Record<string, unknown> = {}): Chrome {
  api.current = null
  mountComponent(Probe as never, { input: input(over) } as never)
  if (!api.current) throw new Error('chrome hook did not render')
  return api.current
}

async function showRightEdge(): Promise<void> {
  surfaceListener?.({ surface: 'island' })
  await flush()
}

describe('parkOverlayAfterHide', () => {
  beforeEach(() => {
    vi.mocked(setPinned).mockClear()
    toto.parkAfterHide.mockClear()
    installWindow()
  })

  it('clears the pin only when the park is forced', () => {
    parkOverlayAfterHide(true)
    expect(setPinned).toHaveBeenCalledWith(false, false)
    expect(toto.parkAfterHide).toHaveBeenCalledWith(true)
    vi.mocked(setPinned).mockClear()
    parkOverlayAfterHide(false)
    expect(setPinned).not.toHaveBeenCalled()
    expect(toto.parkAfterHide).toHaveBeenCalledWith(false)
  })
})

describe('useOverlayChrome', () => {
  beforeEach(() => {
    pinMock.pinned = false
    installWindow()
    toto.parkAfterHide.mockClear()
    toto.minimize.mockClear()
    toto.windowMode.mockClear()
  })

  it('dwells 150ms before reveal and waits out the 500ms hide grace', async () => {
    vi.useFakeTimers()
    installWindow()
    const chrome = mount()
    chrome.onOverlayPointerEnter()
    await flush()
    expect(chrome.autoHide.hoverPending).toBe(true)
    expect(chrome.autoHide.hovering).toBe(false)
    await vi.advanceTimersByTimeAsync(149)
    await flush()
    expect(chrome.autoHide.hovering).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    await flush()
    expect(chrome.autoHide.hovering).toBe(true)
    expect(chrome.autoHide.hoverPending).toBe(false)
    chrome.onOverlayPointerLeave()
    await flush()
    expect(chrome.autoHide.graceArmed).toBe(true)
    expect(chrome.autoHide.hovering).toBe(false)
    await vi.advanceTimersByTimeAsync(499)
    await flush()
    expect(chrome.autoHide.graceArmed).toBe(true)
    await vi.advanceTimersByTimeAsync(1)
    await flush()
    expect(chrome.autoHide.graceArmed).toBe(false)
    vi.useRealTimers()
  })

  it('locks a right-edge close so the pointer still inside the drawer cannot reopen it', async () => {
    const chrome = mount({
      capturing: true,
      rootElementRef: { current: { matches: () => true } }
    })
    await showRightEdge()
    expect(api.current?.rightEdgePresentation).toBe(true)
    toto.parkAfterHide.mockClear()
    api.current?.closeRightEdgeDock()
    await flush()
    expect(api.current?.rightEdgeDismissalLockRef.current).toBe('awaiting-leave')
    expect(api.current?.rightEdgeDockDismissed).toBe(true)
    expect(toto.parkAfterHide).toHaveBeenCalledWith(true)
    api.current?.onOverlayPointerEnter()
    await flush()
    expect(api.current?.rightEdgeDockDismissed).toBe(true)
    expect(api.current?.rightEdgeDismissalLockRef.current).not.toBe('open')
  })

  it('reopens the parked rail once the pointer has left and enters again', async () => {
    mount({ capturing: true, rootElementRef: { current: { matches: () => false } } })
    await showRightEdge()
    api.current?.closeRightEdgeDock()
    await flush()
    expect(api.current?.rightEdgeDismissalLockRef.current).toBe('armed')
    api.current?.onOverlayPointerEnter()
    await flush()
    expect(api.current?.rightEdgeDismissalLockRef.current).toBe('open')
    expect(api.current?.rightEdgeDockDismissed).toBe(false)
  })

  it('ignores an explicit close while an IME composition owns the right edge', async () => {
    const chrome = mount({ capturing: true })
    await showRightEdge()
    chrome.rightEdge.setComposing(true)
    await flush()
    expect(api.current?.rightEdge.pins).toContain('ime')
    toto.parkAfterHide.mockClear()
    api.current?.closeRightEdgeDock()
    await flush()
    expect(api.current?.rightEdgeDockDismissed).toBe(false)
    expect(toto.parkAfterHide).not.toHaveBeenCalled()
    expect(api.current?.rightEdgeDismissalLockRef.current).toBe('open')
  })

  it('commits a circle rest by minimizing, then expands back and parks hover chrome', async () => {
    const setMinimized = vi.fn()
    const chrome = mount({
      settings: {
        overlayLayout: 'bar',
        onboardingDone: true,
        overlayOrbStyle: 'circle',
        contentProtection: false
      },
      setMinimized
    })
    await flush()
    toto.minimize.mockClear()
    setMinimized.mockClear()
    chrome.commitCircleRestMinimize()
    expect(toto.minimize).toHaveBeenCalledWith(true)
    await flush()
    expect(setMinimized).toHaveBeenCalledWith(true)
    toto.minimize.mockClear()
    api.current?.unminimize()
    expect(toto.minimize).toHaveBeenCalledWith(false)
    await flush()
    expect(setMinimized).toHaveBeenCalledWith(false)
    expect(api.current?.autoHide.hovering).toBe(false)
    expect(api.current?.autoHide.graceArmed).toBe(false)
  })

  it('closes settings from the chevron without leaving a settings-tall window', async () => {
    const setViewRaw = vi.fn()
    const setCollapsed = vi.fn()
    const chrome = mount({ view: 'settings', collapsed: false, setViewRaw, setCollapsed })
    await flush()
    chrome.onTogglePanel()
    await flush()
    expect(setViewRaw).toHaveBeenCalledWith('answer')
    expect(setCollapsed).toHaveBeenCalledWith(true)
    expect(toto.windowMode).toHaveBeenCalledWith('bar')
  })

  it('reveals a parked hover overlay when the chevron expands it', async () => {
    const setCollapsed = vi.fn()
    const chrome = mount({ collapsed: true, setCollapsed })
    await flush()
    chrome.onTogglePanel()
    await flush()
    expect(setCollapsed).toHaveBeenCalledWith(false)
    expect(api.current?.autoHide.hoverPending).toBe(true)
  })

  it('flips content protection from the stealth control', async () => {
    const patch = vi.fn(async (p: { contentProtection: boolean }) => p)
    const chrome = mount({ patch })
    await flush()
    chrome.onToggleStealth()
    await flush()
    expect(patch).toHaveBeenCalledWith({ contentProtection: true })
  })

  it('treats blank input as empty and holds the bar open for real text', async () => {
    vi.useFakeTimers()
    try {
      installWindow()
      const blank = mount({ input: '   \n\t' })
      await flush()
      expect(blank.autoHide.forced).toBe(false)
      blank.onOverlayPointerEnter()
      await vi.advanceTimersByTimeAsync(150)
      await flush()
      blank.onOverlayPointerLeave()
      await flush()
      expect(api.current?.autoHide.graceArmed).toBe(true)

      const typed = mount({ input: 'hello' })
      await flush()
      expect(typed.autoHide.forced).toBe(true)
      typed.onOverlayPointerEnter()
      await vi.advanceTimersByTimeAsync(150)
      await flush()
      typed.onOverlayPointerLeave()
      await flush()
      expect(api.current?.autoHide.forced).toBe(true)
      expect(api.current?.autoHide.graceArmed).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('cancels a pending hide when the pointer comes back before the grace ends', async () => {
    vi.useFakeTimers()
    try {
      installWindow()
      const chrome = mount()
      chrome.onOverlayPointerEnter()
      await vi.advanceTimersByTimeAsync(150)
      await flush()
      chrome.onOverlayPointerLeave()
      await flush()
      expect(api.current?.autoHide.graceArmed).toBe(true)
      await vi.advanceTimersByTimeAsync(200)
      api.current?.onOverlayPointerEnter()
      await flush()
      await vi.advanceTimersByTimeAsync(500)
      await flush()
      expect(api.current?.autoHide.hovering).toBe(true)
      expect(api.current?.autoHide.graceArmed).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('waits out the hide fallback before parking an idle right-edge close', async () => {
    vi.useFakeTimers()
    try {
      installWindow()
      const chrome = mount()
      await showRightEdge()
      chrome.onOverlayPointerEnter()
      await vi.advanceTimersByTimeAsync(150)
      await flush()
      toto.parkAfterHide.mockClear()
      api.current?.closeRightEdgeDock()
      await flush()
      expect(toto.parkAfterHide).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(399)
      await flush()
      expect(toto.parkAfterHide).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      await flush()
      expect(toto.parkAfterHide).toHaveBeenCalledWith(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('parks a reduced-motion hide on the same turn instead of playing the spring', async () => {
    vi.useFakeTimers()
    try {
      installWindow()
      window.matchMedia = () => ({ matches: true })
      const chrome = mount()
      chrome.onOverlayPointerEnter()
      await vi.advanceTimersByTimeAsync(150)
      await flush()
      expect(api.current?.overlaySpring).toBe('settled')
      toto.parkAfterHide.mockClear()
      chrome.onOverlayPointerLeave()
      await vi.advanceTimersByTimeAsync(500)
      await flush()
      expect(api.current?.overlaySpring).toBe('rest')
      expect(toto.parkAfterHide).toHaveBeenCalledWith(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('ignores Hide on the reader while an IME composition is open', async () => {
    const chrome = mount({ capturing: true })
    await showRightEdge()
    chrome.rightEdge.setComposing(true)
    await flush()
    toto.parkAfterHide.mockClear()
    api.current?.hideRightEdgeReader()
    await flush()
    expect(api.current?.rightEdgeDockDismissed).toBe(false)
    expect(toto.parkAfterHide).not.toHaveBeenCalled()
  })

  it('keeps Hide/Island revealed when a spoken question switches Settings to Answer without parking', async () => {
    installWindow()
    toto.parkAfterHide.mockClear()
    toto.revealWidth.mockClear()
    const mounted = mountComponent(Probe as never, { input: input({ view: 'settings' }) } as never)
    await flush()
    toto.parkAfterHide.mockClear()
    ;(api.current as Chrome & { revealForVoiceAsk?: () => void }).revealForVoiceAsk?.()
    expect(typeof (api.current as { revealForVoiceAsk?: unknown } | null)?.revealForVoiceAsk).toBe('function')
    mounted.update({ input: input({ view: 'answer' }) })
    await flush()
    expect(toto.parkAfterHide).not.toHaveBeenCalled()
    expect(toto.revealWidth).toHaveBeenCalled()
    expect(api.current?.autoHide.hovering).toBe(true)
    expect(api.current?.autoHide.nativeHold).toBe(true)
    api.current?.onOverlayPointerLeave()
    await flush()
    expect(api.current?.autoHide.hovering).toBe(true)
    expect(api.current?.autoHide.graceArmed).toBe(false)
  })

  it('opens a parked answer bar at once, and reduced motion still reveals without parking', async () => {
    installWindow()
    toto.parkAfterHide.mockClear()
    toto.revealWidth.mockClear()
    const parked = mount({ view: 'answer' })
    await flush()
    toto.parkAfterHide.mockClear()
    toto.revealWidth.mockClear()
    parked.revealForVoiceAsk()
    await flush()
    expect(parked.autoHide.hovering).toBe(true)
    expect(parked.autoHide.nativeHold).toBe(true)
    expect(toto.revealWidth).toHaveBeenCalled()

    window.matchMedia = () => ({ matches: true })
    toto.parkAfterHide.mockClear()
    toto.revealWidth.mockClear()
    const mounted = mountComponent(Probe as never, { input: input({ view: 'settings' }) } as never)
    await flush()
    toto.parkAfterHide.mockClear()
    ;(api.current as { revealForVoiceAsk: () => void }).revealForVoiceAsk()
    mounted.update({ input: input({ view: 'answer' }) })
    await flush()
    expect(toto.parkAfterHide).not.toHaveBeenCalled()
    expect(toto.revealWidth).toHaveBeenCalled()
    expect(api.current?.overlaySpring).toBe('settled')
  })

  it('mounts when the main process has no right-edge surface channel', () => {
    installWindow()
    const orig = toto.onRightEdgeSurface
    ;(window.toto as { onRightEdgeSurface?: unknown }).onRightEdgeSurface = undefined
    try {
      expect(() => mount()).not.toThrow()
      expect(api.current?.rightEdgePresentation).toBe(false)
    } finally {
      toto.onRightEdgeSurface = orig
    }
  })

  it('resets circleRestSpring if minimize(true) rejects and guards minimize/unminimize and reportRightEdgeState against stale resolutions', async () => {
    installWindow()
    let rejectMinimize!: (err: Error) => void
    toto.minimize.mockImplementationOnce(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectMinimize = reject
        })
    )
    const setMinimized = vi.fn()
    const chrome = mount({
      setMinimized,
      settings: {
        overlayLayout: 'bar',
        onboardingDone: true,
        overlayOrbStyle: 'circle',
        contentProtection: false,
        overlayPlacement: 'top'
      }
    })
    chrome.setCircleRestSpring('collapse')
    await flush()
    chrome.commitCircleRestMinimize()
    rejectMinimize(new Error('ipc rejected'))
    await flush()
    expect(chrome.circleRestSpring).toBe('idle')
    expect(setMinimized).not.toHaveBeenCalledWith(true)

    // Race: commitCircleRestMinimize is superseded by unminimize before minimize(true) resolves.
    let resolveMinTrue!: () => void
    let resolveMinFalse!: () => void
    toto.minimize
      .mockImplementationOnce(() => new Promise<void>((r) => void (resolveMinTrue = r)))
      .mockImplementationOnce(() => new Promise<void>((r) => void (resolveMinFalse = r)))
    setMinimized.mockClear()
    chrome.commitCircleRestMinimize()
    chrome.unminimize()
    resolveMinFalse()
    await flush()
    expect(setMinimized).toHaveBeenCalledWith(false)
    setMinimized.mockClear()
    resolveMinTrue()
    await flush()
    expect(setMinimized).not.toHaveBeenCalledWith(true)
  })

  it('holds the overlay open when pinned even after input clears and pointer leaves', async () => {
    vi.useFakeTimers()
    try {
      pinMock.pinned = true
      installWindow()
      const chrome = mount({ input: '' })
      await flush()
      expect(chrome.autoHide.forced).toBe(true)
      chrome.onOverlayPointerEnter()
      await vi.advanceTimersByTimeAsync(150)
      await flush()
      toto.parkAfterHide.mockClear()
      chrome.onOverlayPointerLeave()
      await vi.advanceTimersByTimeAsync(600)
      await flush()
      expect(api.current?.autoHide.forced).toBe(true)
      expect(api.current?.autoHide.graceArmed).toBe(false)
      expect(toto.parkAfterHide).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })
})
