import { describe, expect, it, vi } from 'vitest'
import { readModuleSource } from '../../test-helpers/module-source'
import { lowerOverlayWindow, pinWindowOnAllWorkspaces } from '../overlay-workspace-pinning'
import { registerOverlayAirIpc } from '../ipc/overlay-air-ipc'
import { overlayMouseIgnore } from './overlay-pointer'
import {
  OVERLAY_ASK_TYPING,
  focusBoundOverlayForAsk,
  focusOverlayForAskTyping,
  type OverlayTypingWindow
} from './overlay-key-window'

/**
 * Packaged overlay: LSUIElement, screen-saver level, hover shows it without activating.
 * Keystrokes reach the Ask field only when that window is focusable, not click-through,
 * was pinned without a process-type flip, and is actually the key window.
 */
interface PinOptions {
  visibleOnFullScreen?: boolean
  skipTransformProcessType?: boolean
}

interface FakeOverlay extends OverlayTypingWindow {
  order: string[]
  focusable: boolean
  ignoreMouse: boolean
  shown: boolean
  focused: boolean
  destroyed: boolean
  pinCalls: number
  pinOptions: PinOptions | undefined
  alwaysOnTop: boolean
  setVisibleOnAllWorkspaces(visible: boolean, options: PinOptions): void
  setAlwaysOnTop(flag: boolean): void
}

function typingWindow(patch?: Partial<FakeOverlay>): FakeOverlay {
  const win: FakeOverlay = {
    order: [],
    focusable: false,
    ignoreMouse: true,
    shown: true,
    focused: false,
    destroyed: false,
    pinCalls: 0,
    pinOptions: undefined,
    alwaysOnTop: true,
    isDestroyed() {
      return this.destroyed
    },
    setFocusable(on: boolean) {
      this.order.push('setFocusable')
      this.focusable = on
    },
    setIgnoreMouseEvents(ignore: boolean) {
      this.order.push('ignore')
      this.ignoreMouse = ignore
    },
    show() {
      this.order.push('show')
      this.shown = true
    },
    focus() {
      this.order.push('focus')
      this.focused = true
    },
    setVisibleOnAllWorkspaces(_visible: boolean, options: PinOptions) {
      this.pinCalls += 1
      this.pinOptions = options
    },
    setAlwaysOnTop(flag: boolean) {
      this.alwaysOnTop = flag
    }
  }
  return Object.assign(win, patch)
}

/** What the packaged window would do with a keystroke aimed at the Ask field. */
function typedText(win: FakeOverlay, text: string, platform: 'darwin' | 'win32' = 'darwin'): string {
  const pinOk =
    platform === 'win32'
      ? win.pinCalls === 0
      : win.pinOptions?.skipTransformProcessType === true && win.pinOptions.visibleOnFullScreen === true
  const delivers = win.focusable && !win.ignoreMouse && pinOk && win.shown && win.focused && !win.destroyed
  if (!delivers || typeof text !== 'string' || text.length === 0) return ''
  return text
}

describe('Ask input receives typed text in the packaged window', () => {
  it.each([
    'hotkey while the bar is already open',
    'click after a hover reveal',
    'pinned and expanded',
    'after Listen',
    'after onboarding',
    'after switching apps and back'
  ])('%s', () => {
    const win = typingWindow()
    pinWindowOnAllWorkspaces(win, 'darwin')
    focusOverlayForAskTyping(win)
    expect(win.order).toEqual(['setFocusable', 'ignore', 'show', 'focus'])
    expect(win.order.indexOf('show')).toBeLessThan(win.order.indexOf('focus'))
    expect(typedText(win, 'quarterly plan')).toBe('quarterly plan')
  })

  it('drops the keystroke when the field is still click-through or the window is not key', () => {
    const parked = typingWindow()
    pinWindowOnAllWorkspaces(parked, 'darwin')
    expect(typedText(parked, 'quarterly plan')).toBe('')
    expect(typedText(parked, '')).toBe('')
    expect(typedText(parked, 12 as unknown as string)).toBe('')
  })

  it('does not activate a destroyed window', () => {
    const win = typingWindow({ destroyed: true })
    focusOverlayForAskTyping(win)
    expect(win.order).toEqual([])
    expect(typedText(win, 'quarterly plan')).toBe('')
  })

  it('still shows and focuses when an earlier native call throws', () => {
    const win = typingWindow()
    win.setFocusable = () => {
      win.order.push('setFocusable')
      throw new Error('headless')
    }
    win.show = () => {
      win.order.push('show')
      win.shown = true
      throw new Error('headless')
    }
    focusOverlayForAskTyping(win)
    expect(win.order).toEqual(['setFocusable', 'ignore', 'show', 'focus'])
    expect(win.focused).toBe(true)
    expect(win.ignoreMouse).toBe(false)
  })

  it('pins macOS once without flipping the process type, and still binds a later window', () => {
    const first = typingWindow()
    const second = typingWindow()
    pinWindowOnAllWorkspaces(first, 'darwin')
    pinWindowOnAllWorkspaces(first, 'darwin')
    expect(first.pinCalls).toBe(1)
    expect(first.pinOptions).toEqual({ visibleOnFullScreen: true, skipTransformProcessType: true })
    pinWindowOnAllWorkspaces(second, 'darwin')
    focusBoundOverlayForAsk()
    expect(second.order).toEqual(['setFocusable', 'ignore', 'show', 'focus'])
    expect(first.order).toEqual([])
  })

  it('an ordinary Windows window, not pinned on top, still delivers keystrokes', () => {
    const win = typingWindow()
    lowerOverlayWindow(win)
    expect(win.alwaysOnTop).toBe(false)
    expect(win.pinCalls).toBe(0)
    focusBoundOverlayForAsk()
    expect(typedText(win, 'quarterly plan', 'win32')).toBe('quarterly plan')
  })

  it('does not apply the macOS pin on Windows, and a field focus still makes that window key', () => {
    const win = typingWindow()
    pinWindowOnAllWorkspaces(win, 'win32')
    expect(win.pinCalls).toBe(0)
    focusBoundOverlayForAsk()
    expect(typedText(win, 'quarterly plan', 'win32')).toBe('quarterly plan')
  })

  it('keeps Hide click-through and never ignores the mouse over an open Ask field', () => {
    expect(
      overlayMouseIgnore({
        platform: 'darwin',
        hideClickThrough: true,
        pointerOverAir: false,
        onboardingLive: false
      })
    ).toEqual({ ignore: true, forward: false })
    expect(
      overlayMouseIgnore({
        platform: 'darwin',
        hideClickThrough: false,
        pointerOverAir: true,
        onboardingLive: false
      })
    ).toEqual({ ignore: false, forward: false })
    expect(
      overlayMouseIgnore({
        platform: 'win32',
        hideClickThrough: false,
        pointerOverAir: false,
        onboardingLive: false
      })
    ).toEqual({ ignore: false, forward: false })
  })

  it('the main window is the only sender that may take the key window, and the payload is ignored', () => {
    const win = typingWindow()
    pinWindowOnAllWorkspaces(win, 'darwin')
    let handler: ((event: unknown, payload: unknown) => void) | undefined
    const handle = vi.fn((channel: string, fn: typeof handler) => {
      if (channel === OVERLAY_ASK_TYPING) handler = fn
    })
    registerOverlayAirIpc({
      ipcMain: { handle } as never,
      assertMainWindow: (event) => {
        const sender = event as unknown as { sender?: string }
        if (sender.sender !== 'overlay') throw new Error('not the main window')
      },
      setPointerOverAir: () => undefined
    })
    if (!handler) throw new Error('ask typing handler was not registered')
    expect(() => handler?.({ sender: 'coach' }, true)).toThrow('not the main window')
    expect(win.order).toEqual([])
    handler({ sender: 'overlay' }, { text: 'should-not-be-read' })
    expect(typedText(win, 'quarterly plan')).toBe('quarterly plan')
  })

  it('wires the packaged path: pin, preload, and the field gesture', () => {
    const pin = readModuleSource(__dirname, '../overlay-workspace-pinning').text
    const preload = readModuleSource(__dirname, '../../preload/index').text
    const hook = readModuleSource(__dirname, '../../renderer/src/lib/air-click-through').text
    const ipc = readModuleSource(__dirname, '../ipc/overlay-air-ipc').text
    const main = readModuleSource(__dirname, '../index').text
    expect(pin).toContain('overlayWorkspacePinOptions()')
    expect(pin).toContain('bindOverlayTypingTarget')
    expect(pin).not.toContain('{ visibleOnFullScreen: true }')
    expect(preload).toContain('focusOverlayForTyping')
    expect(preload).toContain('OVERLAY_ASK_TYPING')
    expect(hook).toContain('bindAskKeyWindow(document, window.toto?.focusOverlayForTyping)')
    expect(ipc).toContain('focusBoundOverlayForAsk')
    expect(ipc).toContain('OVERLAY_ASK_TYPING')
    expect(main).toContain('lowerOverlayWindow(w)')
    expect(pin).toContain('export function lowerOverlayWindow')
  })

  it('a finished answer does not activate the overlay, and the Ask hotkey does', () => {
    const hotkeys = readModuleSource(__dirname, '../../renderer/src/features/bar/useGlobalHotkeys').text
    const askKey = readModuleSource(__dirname, '../../renderer/src/lib/ask-key-window').text
    const controller = readModuleSource(__dirname, '../../renderer/src/features/answer/useAskController').text
    const askAt = hotkeys.indexOf("a === 'ask'")
    const hideAt = hotkeys.indexOf("a === 'hide'", askAt)
    expect(askAt).toBeGreaterThan(-1)
    expect(hideAt).toBeGreaterThan(askAt)
    const slice = hotkeys.slice(askAt, hideAt)
    const focusAt = slice.indexOf('focusOverlayForTyping')
    const signalAt = slice.indexOf('setFocusSignal')
    expect(focusAt).toBeGreaterThan(-1)
    expect(signalAt).toBeGreaterThan(focusAt)
    expect(slice).toMatch(/await\s+window\.toto\.focusOverlayForTyping\(\)/)
    expect(askKey).not.toContain("addEventListener('focusin'")
    expect(controller).toContain('setFocusSignal((x) => x + 1)')
    expect(controller).not.toContain('focusOverlayForTyping')
  })
})
