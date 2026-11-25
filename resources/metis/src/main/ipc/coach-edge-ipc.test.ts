import { beforeEach, describe, expect, it, vi } from 'vitest'
import { COACH_EDGE_ACT, COACH_EDGE_IPC, COACH_EDGE_STATE, COACH_EDGE_OFF } from '@shared/coach-edge'

const created: FakeWin[] = []
class FakeWin {
  destroyed = false
  visible = false
  protection: boolean | null = null
  bounds = { x: 0, y: 0, width: 24, height: 72 }
  sent: unknown[][] = []
  webContents = {
    isLoading: () => false,
    on: vi.fn(),
    send: (...a: unknown[]) => void this.sent.push(a)
  }
  isDestroyed = () => this.destroyed
  isVisible = () => this.visible
  showInactive = () => void (this.visible = true)
  destroy = () => void (this.destroyed = true)
  on = vi.fn()
  setBounds = vi.fn()
  getBounds = () => this.bounds
  setContentProtection = (on: boolean) => void (this.protection = on)
}
let settings = { contentProtection: true, onboardingDone: true }

vi.mock('electron', () => ({
  BrowserWindow: class {},
  screen: {
    getPrimaryDisplay: () => ({ bounds: WORK, workArea: WORK }),
    getDisplayMatching: () => ({ bounds: WORK, workArea: WORK })
  }
}))
const WORK = { x: 0, y: 0, width: 1440, height: 900 }
vi.mock('../windows/coach-window', () => ({
  createCoachWindow: vi.fn((opts: { contentProtection: boolean }) => {
    const win = new FakeWin()
    win.protection = opts.contentProtection
    created.push(win)
    return win
  })
}))
vi.mock('../store', () => ({ getSettings: () => settings }))
vi.mock('../dev-env', () => ({ devEnv: () => undefined, devToolsEnabled: () => false }))

import { coachEdgeRect } from '@shared/coach-edge'
import { createCoachWindow } from '../windows/coach-window'
import { prefFromDisplay } from '@shared/display-target'
import { createDisplayTarget } from '../display-target'
import { FOLD, TOP, FakeScreen, type FakeDisplay } from '../display-target-fake-screen.test'
import { registerCoachEdgeIpc } from './coach-edge-ipc'

type Handler = (event: unknown, op: unknown, payload: unknown) => unknown
let handler: Handler
let authorize: ReturnType<typeof vi.fn>
const overlayEvent = { sender: { id: 1, isDestroyed: () => false, send: vi.fn() } }

const live = { enabled: true, contentProtection: true, listening: true }

beforeEach(() => {
  created.length = 0
  settings = { contentProtection: true, onboardingDone: true }
  overlayEvent.sender.send.mockClear()
  authorize = vi.fn()
  const ipcMain = { handle: vi.fn((_c: string, h: Handler) => void (handler = h)) }
  registerCoachEdgeIpc({ ipcMain: ipcMain as never, authorizeSender: authorize as never })
  expect(ipcMain.handle).toHaveBeenCalledWith(COACH_EDGE_IPC, expect.any(Function))
  // The module holds one window across tests: close whatever the last test left, then start clean.
  handler(overlayEvent, 'state', COACH_EDGE_OFF)
  created.length = 0
})

describe('coach edge window in main', () => {
  it('creates no window while the coach is off, and for any unreadable payload', () => {
    handler(overlayEvent, 'state', COACH_EDGE_OFF)
    handler(overlayEvent, 'state', null)
    handler(overlayEvent, 'state', { enabled: 'yes' })
    expect(created).toHaveLength(0)
    expect(authorize).toHaveBeenCalledWith(
      overlayEvent,
      expect.objectContaining({ requireOwner: true, allowedFrames: 'main-window-top' })
    )
  })

  it('creates the window only on a live view, with capture protection following the setting, and feeds it', () => {
    handler(overlayEvent, 'state', live)
    expect(created).toHaveLength(1)
    expect(created[0]!.protection).toBe(true)
    expect(created[0]!.visible).toBe(true)
    expect(created[0]!.sent).toContainEqual([COACH_EDGE_STATE, live])
    handler(overlayEvent, 'state', live)
    expect(created).toHaveLength(1)
  })

  it('re-asserts protection on every publish, so turning Hide off and on is followed', () => {
    handler(overlayEvent, 'state', live)
    settings = { ...settings, contentProtection: false }
    handler(overlayEvent, 'state', live)
    expect(created[0]!.protection).toBe(false)
    settings = { ...settings, contentProtection: true }
    handler(overlayEvent, 'state', live)
    expect(created[0]!.protection).toBe(true)
  })

  it('closes the window when the coach is switched off', () => {
    handler(overlayEvent, 'state', live)
    handler(overlayEvent, 'state', COACH_EDGE_OFF)
    expect(created[0]!.destroyed).toBe(true)
    handler(overlayEvent, 'state', live)
    expect(created).toHaveLength(2)
  })

  it('does not show before onboarding is done', () => {
    settings = { ...settings, onboardingDone: false }
    handler(overlayEvent, 'state', live)
    expect(created).toHaveLength(0)
  })

  it('takes open, shut and taps only from the edge window itself', () => {
    handler(overlayEvent, 'state', live)
    const edge = { sender: created[0]!.webContents }
    const stranger = { sender: { id: 9 } }
    handler(stranger, 'open', undefined)
    handler(overlayEvent, 'open', undefined)
    expect(created[0]!.setBounds).not.toHaveBeenCalled()
    handler(edge, 'open', undefined)
    handler(edge, 'shut', undefined)
    expect(created[0]!.setBounds).toHaveBeenCalledTimes(2)
    handler(stranger, 'act', 'consent-accept')
    handler(overlayEvent, 'act', 'consent-accept')
    expect(overlayEvent.sender.send).not.toHaveBeenCalled()
  })

  it('forwards a known tap to the overlay and drops an unknown one', () => {
    handler(overlayEvent, 'state', live)
    const edge = { sender: created[0]!.webContents }
    handler(edge, 'act', 'consent-accept')
    handler(edge, 'act', 'delete-everything')
    expect(overlayEvent.sender.send.mock.calls).toEqual([[COACH_EDGE_ACT, 'consent-accept']])
  })
})

describe('coach edge window on the chosen display', () => {
  function withTarget(pref: ReturnType<typeof prefFromDisplay> | null) {
    const screen = new FakeScreen()
    let chosen = pref
    const target = createDisplayTarget<FakeDisplay>({ screen, readPref: () => chosen })
    target.start()
    let h!: Handler
    registerCoachEdgeIpc({
      ipcMain: { handle: vi.fn((_c: string, fn: Handler) => void (h = fn)) } as never,
      authorizeSender: vi.fn() as never,
      display: target as never
    })
    h(overlayEvent, 'state', COACH_EDGE_OFF)
    created.length = 0
    return { screen, target, h, choose: (p: typeof pref) => void (chosen = p) }
  }

  it('opens on the right edge of Fold while the pointer is on another display', () => {
    const { screen, h } = withTarget(prefFromDisplay(FOLD))
    screen.pointer = { x: 50, y: -400 }
    h(overlayEvent, 'state', live)
    const bounds = vi.mocked(createCoachWindow).mock.calls.at(-1)![0].bounds
    expect(bounds).toEqual(coachEdgeRect(FOLD.workArea, false))
    expect(bounds.x + bounds.width).toBe(FOLD.workArea.x + FOLD.workArea.width)
    h(overlayEvent, 'state', COACH_EDGE_OFF)
  })

  it('follows a changed choice to the top display (negative coordinates), open or shut', () => {
    const { target, h, choose } = withTarget(prefFromDisplay(FOLD))
    h(overlayEvent, 'state', live)
    const win = created[0]!
    win.setBounds.mockClear()
    choose(prefFromDisplay(TOP))
    target.refresh()
    expect(win.setBounds).toHaveBeenLastCalledWith(coachEdgeRect(TOP.workArea, false), false)
    const edge = { sender: win.webContents }
    h(edge, 'open', undefined)
    choose(prefFromDisplay(FOLD))
    target.refresh()
    expect(win.setBounds).toHaveBeenLastCalledWith(coachEdgeRect(FOLD.workArea, true), false)
    h(overlayEvent, 'state', COACH_EDGE_OFF)
  })
})
