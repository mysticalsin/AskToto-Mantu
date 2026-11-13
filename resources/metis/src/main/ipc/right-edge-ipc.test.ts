/**
 * right-edge-ipc.test.ts: the page that reported its right-edge state owns the session (M2-0202). Its reload, crash
 * or teardown drops its pins and its pending Reader, a replaced page's teardown never clears its successor's, and a
 * display change re-reads the surface once the window has re-anchored.
 */
import { EventEmitter } from 'node:events'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { IPC } from '@shared/ipc'
import type { RightEdgeState, RightEdgeSurfaceState } from '@shared/right-edge-state'
import { createRightEdgeSession } from '../island/right-edge-session'
import { registerRightEdgeIpc } from './right-edge-ipc'

type Handler = (event: Electron.IpcMainInvokeEvent, raw: unknown) => RightEdgeSurfaceState

const fakes = vi.hoisted(() => ({
  handlers: new Map<string, unknown>(),
  displayListeners: new Map<string, Array<() => void>>()
}))
vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: unknown) => void fakes.handlers.set(channel, handler)
  },
  screen: {
    on: (event: string, listener: () => void) => {
      fakes.displayListeners.set(event, [...(fakes.displayListeners.get(event) ?? []), listener])
    }
  }
}))

const PAGE_EVENTS = ['did-start-loading', 'render-process-gone', 'destroyed'] as const
const REPEATABLE_EVENTS = ['did-start-loading', 'render-process-gone'] as const
const DISPLAY_EVENTS = ['display-added', 'display-removed', 'display-metrics-changed'] as const

const REST: RightEdgeSurfaceState = {
  surface: 'rest',
  restKind: 'handle',
  edgeClass: 'W',
  cardMaxHeight: 392,
  slotMax: 236
}
const MOVED: RightEdgeSurfaceState = { ...REST, edgeClass: 'S', cardMaxHeight: 300, slotMax: 180 }
const READER_PINNED: RightEdgeState = { surface: 'reader', contentHeight: 640, pins: ['user'] }
const ISLAND_TYPING: RightEdgeState = { surface: 'island', contentHeight: 120, pins: ['typing'] }
const MALFORMED: Array<[string, unknown]> = [
  ['null', null],
  ['a string', 'island'],
  ['a negative height', { surface: 'island', contentHeight: -1, pins: [] }],
  ['an unknown pin', { surface: 'island', contentHeight: 1, pins: ['bogus'] }]
]

/** A page stand-in: the handler only listens on the sender and compares it by identity. */
class FakePage extends EventEmitter {}

function setup() {
  let surface = REST
  const send = vi.fn()
  const session = createRightEdgeSession({ surface: () => surface, send, onPinsCleared: () => undefined })
  const reset = vi.spyOn(session, 'reset')
  const assertMainWindow = vi.fn()
  registerRightEdgeIpc(assertMainWindow, session, () => surface)
  const handler = fakes.handlers.get(IPC.rightEdgeState) as Handler | undefined
  if (!handler) throw new Error('the right-edge handler was not registered')
  return {
    session,
    reset,
    send,
    assertMainWindow,
    report: (page: FakePage, raw: unknown = READER_PINNED): RightEdgeSurfaceState =>
      handler({ sender: page } as unknown as Electron.IpcMainInvokeEvent, raw),
    displayChanged: (event: string): void => {
      for (const listener of fakes.displayListeners.get(event) ?? []) listener()
    },
    setSurface: (next: RightEdgeSurfaceState): void => {
      surface = next
    }
  }
}

beforeEach(() => {
  fakes.handlers.clear()
  fakes.displayListeners.clear()
})

describe('right-edge IPC (M2-0202): the reporting page owns the session', () => {
  it('answers a valid report with the current surface and stores it, behind the main-window gate', () => {
    const t = setup()
    expect(t.report(new FakePage())).toBe(REST)
    expect(t.assertMainWindow).toHaveBeenCalledOnce()
    expect(t.session.pins()).toEqual(['user'])
    expect(t.session.readerPending()).toBe(true)
  })

  it.each(PAGE_EVENTS)('drops the pins and the pending Reader when the reporting page emits %s', (event) => {
    const t = setup()
    const page = new FakePage()
    t.report(page)
    expect(t.session.pins()).toEqual(['user'])
    page.emit(event)
    expect(t.session.pins()).toEqual([])
    expect(t.session.readerPending()).toBe(false)
    expect(t.reset).toHaveBeenCalledOnce()
  })

  it.each(REPEATABLE_EVENTS)('resets again on a second %s from the same page', (event) => {
    const t = setup()
    const page = new FakePage()
    t.report(page)
    page.emit(event)
    t.report(page)
    expect(t.session.pins()).toEqual(['user'])
    page.emit(event)
    expect(t.session.pins()).toEqual([])
    expect(t.reset).toHaveBeenCalledTimes(2)
  })

  it.each(PAGE_EVENTS)('watches a page once: two reports and one %s reset once', (event) => {
    const t = setup()
    const page = new FakePage()
    t.report(page)
    t.report(page, ISLAND_TYPING)
    page.emit(event)
    expect(t.reset).toHaveBeenCalledOnce()
    expect(t.session.pins()).toEqual([])
  })

  it.each(PAGE_EVENTS)('once a second page reports, %s resets only from that page', (event) => {
    const t = setup()
    const first = new FakePage()
    const second = new FakePage()
    t.report(first)
    t.report(second, ISLAND_TYPING)
    first.emit(event)
    expect(t.session.pins()).toEqual(['typing'])
    expect(t.reset).not.toHaveBeenCalled()
    second.emit(event)
    expect(t.session.pins()).toEqual([])
    expect(t.reset).toHaveBeenCalledOnce()
  })

  it('ownership follows the latest report: a page that reports again owns the session again', () => {
    const t = setup()
    const first = new FakePage()
    const second = new FakePage()
    t.report(first)
    t.report(second, ISLAND_TYPING)
    t.report(first)
    second.emit('did-start-loading')
    expect(t.session.pins()).toEqual(['user'])
    expect(t.reset).not.toHaveBeenCalled()
    first.emit('did-start-loading')
    expect(t.session.pins()).toEqual([])
  })

  it('a sender the gate refuses is not answered, not watched and never becomes the owner', () => {
    const t = setup()
    const page = new FakePage()
    const intruder = new FakePage()
    t.report(page)
    t.assertMainWindow.mockImplementationOnce(() => {
      throw new Error('IPC denied: sender is not the main window')
    })
    expect(() => t.report(intruder, ISLAND_TYPING)).toThrow('IPC denied')
    intruder.emit('did-start-loading')
    expect(t.session.pins()).toEqual(['user'])
    expect(t.reset).not.toHaveBeenCalled()
    page.emit('did-start-loading')
    expect(t.session.pins()).toEqual([])
  })

  it.each(MALFORMED)('drops a malformed report (%s) and still answers with the current surface', (_name, raw) => {
    const t = setup()
    const page = new FakePage()
    t.report(page)
    t.setSurface(MOVED)
    expect(t.report(page, raw)).toBe(MOVED)
    expect(t.session.pins()).toEqual(['user'])
    expect(t.session.pageSurface()).toBe('reader')
  })

  // Today's behaviour, pinned so that changing it is a decision: ownership moves on every report the gate admits,
  // valid or not, so the first page's pins outlive it until the second page reports validly or goes away. The
  // app's own page never sends a malformed report.
  it('a malformed report still makes its page the owner', () => {
    const t = setup()
    const first = new FakePage()
    const second = new FakePage()
    t.report(first)
    expect(t.report(second, { surface: 'nowhere' })).toBe(REST)
    first.emit('destroyed')
    expect(t.session.pins()).toEqual(['user'])
    expect(t.reset).not.toHaveBeenCalled()
    second.emit('did-start-loading')
    expect(t.session.pins()).toEqual([])
  })

  it.each(DISPLAY_EVENTS)('after %s, pushes the surface read once the event dispatch is over', async (event) => {
    const t = setup()
    t.report(new FakePage())
    t.displayChanged(event)
    // The window re-anchors later in the same dispatch.
    t.setSurface(MOVED)
    expect(t.send).not.toHaveBeenCalled()
    await new Promise((resolve) => setImmediate(resolve))
    expect(t.send).toHaveBeenCalledExactlyOnceWith(MOVED)
  })
})
