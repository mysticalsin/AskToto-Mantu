import { describe, expect, it, vi } from 'vitest'
import { HOME_IPC } from '@shared/home'
import { defaultHomeBounds, type HomeDisplay, type HomeRect } from '@shared/home-geometry'
import type { MemoryPartitionChange } from '../../memory-partition/memory-partitions'
import type { HomeWindowHandle } from '../../windows/home-window'
import { createHomeRuntime, type HomeRuntimeDeps } from './home-runtime'

const BUILT_IN: HomeDisplay = { id: 1, workArea: { x: 0, y: 37, width: 1512, height: 945 } }
const EXTERNAL: HomeDisplay = { id: 2, workArea: { x: 1512, y: 25, width: 2560, height: 1415 } }

interface FakeWindow extends HomeWindowHandle {
  bounds: HomeRect
  protection: boolean[]
  focused: number
  sent: string[]
  reloaded: number
  destroyed: boolean
  fireBoundsChanged(): void
  close(): void
  sender: object
}

function fakeWindow(bounds: HomeRect, contentProtection: boolean): FakeWindow {
  const boundsListeners: Array<() => void> = []
  const closedListeners: Array<() => void> = []
  const sender = {}
  const w: FakeWindow = {
    webContentsId: 7,
    bounds: { ...bounds },
    protection: [contentProtection],
    focused: 0,
    sent: [],
    reloaded: 0,
    destroyed: false,
    sender,
    isOwnTopFrame: (s, frame) =>
      !w.destroyed && s === sender && !!frame && frame.parent === null && frame.url === 'file:///home.html',
    getBounds: () => ({ ...w.bounds }),
    setBounds: (b) => {
      w.bounds = { ...b }
    },
    setContentProtection: (on) => void w.protection.push(on),
    showAndFocus: () => void (w.focused += 1),
    send: (channel) => void w.sent.push(channel),
    reload: () => void (w.reloaded += 1),
    isDestroyed: () => w.destroyed,
    onBoundsChanged: (l) => void boundsListeners.push(l),
    onClosed: (l) => void closedListeners.push(l),
    fireBoundsChanged: () => {
      for (const l of boundsListeners) l()
    },
    close: () => {
      w.destroyed = true
      for (const l of closedListeners) l()
    }
  }
  return w
}

function setup(over: Partial<HomeRuntimeDeps> = {}) {
  const windows: FakeWindow[] = []
  let saved: Record<string, unknown> | null = null
  let displays = [BUILT_IN, EXTERNAL]
  let cursor: HomeDisplay = BUILT_IN
  let protect = true
  const audit = vi.fn()
  const changes: Array<(change: MemoryPartitionChange) => void> = []
  const deps: HomeRuntimeDeps = {
    createWindow: (bounds, cp) => {
      const w = fakeWindow(bounds, cp)
      windows.push(w)
      return w
    },
    displays: () => displays,
    cursorDisplay: () => cursor,
    readSaved: () => saved,
    writeSaved: (next) => {
      saved = next
    },
    contentProtection: () => protect,
    canOpen: () => true,
    now: () => 1000,
    onPartitionChange: (l) => {
      changes.push(l)
      return () => {}
    },
    audit,
    ...over
  }
  const runtime = createHomeRuntime(deps)
  return {
    runtime,
    windows,
    audit,
    saved: () => saved,
    setDisplays: (d: HomeDisplay[]) => {
      displays = d
    },
    setCursor: (d: HomeDisplay) => {
      cursor = d
    },
    setProtect: (on: boolean) => {
      protect = on
    },
    fireChange: (c: MemoryPartitionChange) => changes.forEach((l) => l(c))
  }
}

describe('Home runtime (G51)', () => {
  it('every entry point opens the same one window: a second open focuses it', () => {
    const t = setup()
    expect(t.runtime.open('shortcut')).toBe('opened')
    expect(t.runtime.open('notch')).toBe('focused')
    expect(t.runtime.open('tray')).toBe('focused')
    expect(t.windows).toHaveLength(1)
    expect(t.windows[0].focused).toBe(2)
    expect(t.audit).toHaveBeenCalledWith('opened', { reason: 'shortcut' })
    expect(t.audit).toHaveBeenCalledWith('focused', { reason: 'notch' })
  })

  it('does not open before onboarding is done', () => {
    const t = setup({ canOpen: () => false })
    expect(t.runtime.open('shortcut')).toBe('refused')
    expect(t.windows).toHaveLength(0)
    expect(t.audit).toHaveBeenCalledWith('refused', { reason: 'shortcut' })
  })

  it('opens on the display under the pointer, at the default top-edge place', () => {
    const t = setup()
    t.setCursor(EXTERNAL)
    t.runtime.open('shortcut')
    expect(t.windows[0].bounds).toEqual(defaultHomeBounds(EXTERNAL.workArea))
  })

  it('remembers where the person put it on that display and reopens there', () => {
    const t = setup()
    t.runtime.open('shortcut')
    t.windows[0].bounds = { x: 200, y: 300, width: 900, height: 600 }
    t.windows[0].fireBoundsChanged()
    expect(Object.keys(t.saved() ?? {})).toEqual(['1'])
    t.windows[0].close()
    expect(t.runtime.isOpen()).toBe(false)
    t.runtime.open('tray')
    expect(t.windows[1].bounds).toEqual({ x: 200, y: 300, width: 900, height: 600 })
  })

  it('follows the capture setting on create and whenever it changes', () => {
    const t = setup()
    t.setProtect(false)
    t.runtime.open('shortcut')
    expect(t.windows[0].protection).toEqual([false])
    t.setProtect(true)
    t.runtime.applyContentProtection()
    expect(t.windows[0].protection).toEqual([false, true])
  })

  it('only the open window’s own top frame is Home: not a subframe, another sender, or a closed window', () => {
    const t = setup()
    expect(t.runtime.isHomeSender({ sender: {}, senderFrame: { parent: null, url: 'file:///home.html' } })).toBe(false)
    t.runtime.open('shortcut')
    const w = t.windows[0]
    expect(t.runtime.isHomeSender({ sender: w.sender, senderFrame: { parent: null, url: 'file:///home.html' } })).toBe(
      true
    )
    expect(t.runtime.isHomeSender({ sender: w.sender, senderFrame: { parent: {}, url: 'file:///home.html' } })).toBe(
      false
    )
    expect(t.runtime.isHomeSender({ sender: {}, senderFrame: { parent: null, url: 'file:///home.html' } })).toBe(false)
    expect(t.runtime.isHomeSender({ sender: w.sender, senderFrame: { parent: null, url: 'https://x.test/' } })).toBe(
      false
    )
    w.close()
    expect(t.runtime.isHomeSender({ sender: w.sender, senderFrame: { parent: null, url: 'file:///home.html' } })).toBe(
      false
    )
  })

  it('the Dock focuses Home only when it is open, so a launch activation never opens it', () => {
    const t = setup()
    expect(t.runtime.activate()).toBe(false)
    expect(t.windows).toHaveLength(0)
    t.runtime.open('shortcut')
    expect(t.runtime.activate()).toBe(true)
    expect(t.windows[0].focused).toBe(1)
  })

  it('a removed display brings Home back whole onto a remaining display', () => {
    const t = setup()
    t.setCursor(EXTERNAL)
    t.runtime.open('shortcut')
    t.setDisplays([BUILT_IN])
    t.runtime.displaysChanged()
    const b = t.windows[0].bounds
    const wa = BUILT_IN.workArea
    expect(b.x).toBeGreaterThanOrEqual(wa.x)
    expect(b.y).toBeGreaterThanOrEqual(wa.y)
    expect(b.x + b.width).toBeLessThanOrEqual(wa.x + wa.width)
    expect(b.y + b.height).toBeLessThanOrEqual(wa.y + wa.height)
    expect(t.audit).toHaveBeenCalledWith('rehomed', {})
  })

  it('tells only an open Home that something changed, with no payload', () => {
    const t = setup()
    t.runtime.notifyChanged()
    t.runtime.open('shortcut')
    t.runtime.notifyChanged()
    expect(t.windows[0].sent).toEqual([HOME_IPC.changed])
  })

  it('a failing settings write never breaks the window', () => {
    const warn = vi.fn()
    const t = setup({
      writeSaved: () => {
        throw new Error('disk full')
      },
      warn
    })
    t.runtime.open('shortcut')
    expect(() => t.windows[0].fireBoundsChanged()).not.toThrow()
    expect(warn).toHaveBeenCalled()
  })

  it("the owner's partition ending reloads the open Home window; a partition starting from none leaves it alone", () => {
    const t = setup()
    t.runtime.open('shortcut')
    const w = t.windows[0]
    t.fireChange({ from: null, to: 'p1' })
    expect(w.reloaded).toBe(0)
    t.fireChange({ from: 'p1', to: null })
    expect(w.reloaded).toBe(1)
    t.fireChange({ from: 'p1', to: 'p2' })
    expect(w.reloaded).toBe(2)
    w.close()
    expect(() => t.fireChange({ from: 'p2', to: null })).not.toThrow()
    expect(w.reloaded).toBe(2)
    const none = setup()
    expect(() => none.fireChange({ from: 'p1', to: null })).not.toThrow()
  })
})
