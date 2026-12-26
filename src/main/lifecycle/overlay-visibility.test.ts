import { EventEmitter } from 'node:events'
import { describe, expect, it } from 'vitest'
import { OVERLAY_VISIBILITY_IPC, type OverlayVisibility } from '../../shared/overlay-visibility-ipc'
import type { SuspensionBlocker } from './overlay-suspension-hold'
import { bindOverlayShownState, publishOverlayVisibility, type OverlayVisibilityWindow } from './overlay-visibility'

type Sent = { channel: string; payload: OverlayVisibility }

function fakeOverlay(visible = true) {
  const contents = new EventEmitter() as EventEmitter & OverlayVisibilityWindow['webContents'] & { sent: Sent[] }
  let contentsDestroyed = false
  contents.sent = []
  contents.isDestroyed = () => contentsDestroyed
  contents.send = (channel: string, payload: OverlayVisibility) => {
    contents.sent.push({ channel, payload })
  }
  const win = new EventEmitter() as EventEmitter &
    OverlayVisibilityWindow & {
      show(): void
      hide(): void
      minimize(): void
      restore(): void
      close(): void
      reload(): void
    }
  let shown = visible
  let minimized = false
  let destroyed = false
  win.webContents = contents
  win.isDestroyed = () => destroyed
  win.isVisible = () => shown
  win.isMinimized = () => minimized
  win.show = () => {
    shown = true
    win.emit('show')
  }
  win.hide = () => {
    shown = false
    win.emit('hide')
  }
  win.minimize = () => {
    minimized = true
    win.emit('minimize')
  }
  win.restore = () => {
    minimized = false
    win.emit('restore')
  }
  win.close = () => {
    shown = false
    destroyed = true
    contentsDestroyed = true
    win.emit('closed')
  }
  win.reload = () => contents.emit('did-finish-load')
  return { win, contents }
}

const states = (sent: Sent[]): boolean[] => sent.map((s) => s.payload.visible)

describe('publishOverlayVisibility (orbs pause while the overlay is hidden; backgroundThrottling is off)', () => {
  it('tells the overlay renderer on hide, show, minimize and restore (tray Show/Hide uses hide and show)', () => {
    const { win, contents } = fakeOverlay(true)
    publishOverlayVisibility(win)
    win.hide()
    win.show()
    win.minimize()
    win.restore()
    expect(contents.sent.every((s) => s.channel === OVERLAY_VISIBILITY_IPC.changed)).toBe(true)
    expect(states(contents.sent)).toEqual([false, true, false, true])
  })

  it('numbers every message so the renderer can drop a stale one', () => {
    const { win, contents } = fakeOverlay(true)
    publishOverlayVisibility(win)
    win.hide()
    win.show()
    const seqs = contents.sent.map((s) => s.payload.seq)
    expect(seqs[1]).toBeGreaterThan(seqs[0])
  })

  it('a minimized window stays hidden when it is shown, until it is restored', () => {
    const { win, contents } = fakeOverlay(true)
    publishOverlayVisibility(win)
    win.minimize()
    win.show()
    win.restore()
    expect(states(contents.sent)).toEqual([false, true])
  })

  it('does not repeat an unchanged state, but always answers a renderer (re)load', () => {
    const { win, contents } = fakeOverlay(false)
    publishOverlayVisibility(win)
    win.hide()
    expect(contents.sent).toHaveLength(0)
    win.reload()
    win.reload()
    expect(states(contents.sent)).toEqual([false, false])
  })

  it('never leaks to another window: each overlay only ever hears its own state', () => {
    const a = fakeOverlay(true)
    const b = fakeOverlay(true)
    publishOverlayVisibility(a.win)
    a.win.hide()
    expect(states(a.contents.sent)).toEqual([false])
    expect(b.contents.sent).toHaveLength(0)
  })

  it('sends nothing once the window or its renderer is gone', () => {
    const { win, contents } = fakeOverlay(true)
    publishOverlayVisibility(win)
    win.close()
    win.emit('hide')
    contents.emit('did-finish-load')
    expect(contents.sent).toHaveLength(0)
  })
})

describe('bindOverlayShownState', () => {
  it('keeps the App Nap hold and publishes visibility from the same show/hide transitions', () => {
    const active = new Set<number>()
    let next = 1
    const blocker: SuspensionBlocker = {
      start: () => {
        const id = next++
        active.add(id)
        return id
      },
      stop: (id) => active.delete(id),
      isStarted: (id) => active.has(id)
    }
    const { win, contents } = fakeOverlay(true)
    bindOverlayShownState(win, blocker)
    expect(active.size).toBe(1)
    win.hide()
    expect(active.size).toBe(0)
    expect(states(contents.sent)).toEqual([false])
    win.show()
    expect(active.size).toBe(1)
    expect(states(contents.sent)).toEqual([false, true])
  })
})
