import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  COACH_EDGE_ACT,
  COACH_EDGE_IPC,
  COACH_EDGE_OFF,
  COACH_EDGE_STATE,
  COACH_EDGE_SYNC_CP_EVENT
} from '@shared/coach-edge'
import { readModuleSource } from '../../test-helpers/module-source'
import { placeWindowOn } from '../display-target'

const created: FakeWin[] = []
class FakeWin {
  destroyed = false
  visible = false
  protection: boolean | null = null
  bounds = { x: 0, y: 0, width: 24, height: 72 }
  events: string[] = []
  handlers = new Map<string, () => void>()
  once = (event: string, listener: () => void) => void this.handlers.set(event, listener)
  removeListener = (event: string) => void this.handlers.delete(event)
  /** The compositor's first paint: the window becomes showable. */
  readyToShow = () => this.handlers.get('ready-to-show')?.()
  sent: unknown[][] = []
  webContents = {
    isLoading: () => false,
    on: vi.fn(),
    send: (...a: unknown[]) => void this.sent.push(a)
  }
  isDestroyed = () => this.destroyed
  isVisible = () => this.visible
  showInactive = () => {
    this.visible = true
    this.events.push('show')
  }
  hide = () => {
    this.visible = false
    this.events.push('hide')
  }
  show = vi.fn()
  focus = vi.fn()
  ignore: boolean[] = []
  forwarded = false
  setIgnoreMouseEvents = (on: boolean, opts?: { forward?: boolean }) => {
    this.ignore.push(on)
    this.forwarded = opts?.forward === true
  }
  destroy = () => void (this.destroyed = true)
  on = vi.fn()
  setBounds = vi.fn((b: typeof this.bounds) => {
    this.bounds = { ...b }
    this.events.push('bounds')
  })
  getBounds = () => this.bounds
  setContentProtection = (on: boolean) => void (this.protection = on)
}
let settings = { contentProtection: true, onboardingDone: true }

let fakeScreenForElectron: FakeScreen
vi.mock('electron', () => ({
  BrowserWindow: class {},
  get screen() {
    return fakeScreenForElectron
  }
}))
vi.mock('../windows/coach-window', () => ({
  createCoachWindow: vi.fn((opts: { contentProtection: boolean; bounds: FakeWin['bounds'] }) => {
    const win = new FakeWin()
    win.bounds = { ...opts.bounds }
    win.protection = opts.contentProtection
    created.push(win)
    return win
  }),
  destroyCoachWindow: (win: { isDestroyed: () => boolean; destroy: () => void } | null) => {
    if (win && !win.isDestroyed()) win.destroy()
  }
}))
const env = vi.hoisted(() => ({ disableCp: undefined as string | undefined }))
vi.mock('../store', () => ({ getSettings: () => settings }))
vi.mock('../dev-env', () => ({
  devEnv: (name: string) => (name === 'ASKTOTO_DISABLE_CP' ? env.disableCp : undefined),
  devToolsEnabled: () => false
}))

import { coachEdgeRect } from '@shared/coach-edge'
import { createCoachWindow } from '../windows/coach-window'
import { prefFromDisplay } from '@shared/display-target'
import { createDisplayTarget } from '../display-target'
import { BUILT_IN, FOLD, TOP, FakeScreen, type FakeDisplay } from '../display-target-fake-screen.test'
import { registerCoachEdgeIpc } from './coach-edge-ipc'
import * as coachEdgeIpc from './coach-edge-ipc'

type Handler = (event: unknown, op: unknown, payload: unknown) => unknown
let handler: Handler
let authorize: ReturnType<typeof vi.fn>
const overlayEvent = { sender: { id: 1, isDestroyed: () => false, send: vi.fn() } }

const live = { enabled: true, contentProtection: true, listening: true }

beforeEach(() => {
  created.length = 0
  fakeScreenForElectron = new FakeScreen()
  env.disableCp = undefined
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

  it('destroys the coach window immediately when Settings flips liveCoach off and blocks stale publishes', () => {
    settings = { contentProtection: true, onboardingDone: true, liveCoach: true } as typeof settings
    handler(overlayEvent, 'state', live)
    expect(created).toHaveLength(1)
    created[0]!.readyToShow()
    expect(created[0]!.visible).toBe(true)

    // User flips Live Coach off in Settings: settingsPatch emits COACH_EDGE_SYNC_CP_EVENT.
    settings = { contentProtection: true, onboardingDone: true, liveCoach: false } as typeof settings
    process.emit(COACH_EDGE_SYNC_CP_EVENT as never)
    expect(created[0]!.destroyed).toBe(true)

    // A stale live publish or overlay-show while liveCoach is false must never rebuild or show the coach window.
    handler(overlayEvent, 'state', live)
    coachEdgeIpc.setCoachOverlayVisible(true)
    expect(created).toHaveLength(1)
  })

  it('creates the window only on a live view, keeps capture protection on, and feeds it', () => {
    handler(overlayEvent, 'state', live)
    expect(created).toHaveLength(1)
    expect(created[0]!.protection).toBe(true)
    expect(created[0]!.visible).toBe(false)
    created[0]!.readyToShow()
    expect(created[0]!.visible).toBe(true)
    expect(created[0]!.sent).toContainEqual([COACH_EDGE_STATE, live])
    handler(overlayEvent, 'state', live)
    expect(created).toHaveLength(1)
  })

  it('mirrors Hide from screen capture in both directions and honours the dev hatch', () => {
    settings = { ...settings, contentProtection: false }
    handler(overlayEvent, 'state', live)
    expect(created).toHaveLength(1)
    expect(created[0]!.protection).toBe(false)
    expect(vi.mocked(createCoachWindow).mock.calls.at(-1)![0].contentProtection).toBe(false)
    // A subsequent state publish keeps contentProtection false when Metis is visible.
    handler(overlayEvent, 'state', { ...live, contentProtection: false })
    expect(created[0]!.protection).toBe(false)

    settings = { ...settings, contentProtection: true }
    handler(overlayEvent, 'state', live)
    expect(created[0]!.protection).toBe(true)

    env.disableCp = '1'
    handler(overlayEvent, 'state', live)
    expect(created[0]!.protection).toBe(false)

    env.disableCp = ''
    handler(overlayEvent, 'state', live)
    expect(created[0]!.protection).toBe(true)

    env.disableCp = undefined
    settings = { ...settings, contentProtection: false }
    handler(overlayEvent, 'state', live)
    expect(created[0]!.protection).toBe(false)
  })

  it('mirrors desktop overlay visibility via setCoachOverlayVisible without stealing focus', () => {
    handler(overlayEvent, 'state', live)
    const win = created[0]!
    win.readyToShow()
    expect(win.visible).toBe(true)

    // Hiding Metis immediately hides Coach and suppresses showInactive on state/open publishes.
    coachEdgeIpc.setCoachOverlayVisible(false)
    expect(win.visible).toBe(false)
    expect(win.events.at(-1)).toBe('hide')

    const edge = { sender: win.webContents }
    handler(overlayEvent, 'state', live)
    handler(edge, 'open', 260)
    expect(win.visible).toBe(false)

    // Showing Metis restores Coach via showInactive.
    coachEdgeIpc.setCoachOverlayVisible(true)
    expect(win.visible).toBe(true)
    expect(win.events.at(-1)).toBe('show')
    expect(win.show).not.toHaveBeenCalled()
    expect(win.focus).not.toHaveBeenCalled()
  })

  it('defers first show while overlay is hidden and shows once overlay becomes visible', () => {
    coachEdgeIpc.setCoachOverlayVisible(false)
    handler(overlayEvent, 'state', live)
    const win = created[0]!
    win.readyToShow()
    expect(win.visible).toBe(false)
    coachEdgeIpc.setCoachOverlayVisible(true)
    expect(win.visible).toBe(true)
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

  it('takes shut and taps only from the edge window, while allowing authorized overlay open', () => {
    handler(overlayEvent, 'state', live)
    created[0]!.readyToShow()
    created[0]!.setBounds.mockClear()
    const edge = { sender: created[0]!.webContents }
    const stranger = { sender: { id: 9 } }
    handler(stranger, 'open', undefined)
    expect(created[0]!.setBounds).not.toHaveBeenCalled()

    // Authorized overlay (e.g. ExternalPreBriefPopup) can open Coach Edge and notifies the edge renderer.
    handler(overlayEvent, 'open', undefined)
    expect(authorize).toHaveBeenCalledWith(
      overlayEvent,
      expect.objectContaining({ surface: 'coach-edge.open', requireOwner: true, allowedFrames: 'main-window-top' })
    )
    expect(created[0]!.setBounds).toHaveBeenCalledTimes(process.platform === 'win32' ? 2 : 1)
    expect(created[0]!.sent.at(-1)).toEqual([COACH_EDGE_STATE, expect.objectContaining({ openRequestSeq: 1 })])

    created[0]!.setBounds.mockClear()
    handler(overlayEvent, 'shut', undefined)
    expect(created[0]!.setBounds).not.toHaveBeenCalled()
    handler(edge, 'open', undefined)
    handler(edge, 'shut', undefined)
    expect(created[0]!.setBounds).toHaveBeenCalledTimes(process.platform === 'win32' ? 4 : 2)
    handler(stranger, 'act', 'consent-accept')
    handler(overlayEvent, 'act', 'consent-accept')
    expect(overlayEvent.sender.send).not.toHaveBeenCalled()
  })

  it('opens to a compact height, rejects a bad height, and never steals focus', () => {
    handler(overlayEvent, 'state', live)
    const win = created[0]!
    win.readyToShow()
    const edge = { sender: win.webContents }
    const stranger = { sender: { id: 9 } }
    handler(stranger, 'open', 220)
    expect(win.bounds.height).toBe(72)
    handler(edge, 'open', 220)
    expect(win.bounds.width).toBe(420)
    expect(win.bounds.height).toBe(224)
    const area = BUILT_IN.workArea
    expect(area.x + area.width - (win.bounds.x + win.bounds.width)).toBe(12)
    expect(win.bounds.x).toBeGreaterThanOrEqual(area.x)
    expect(win.bounds.y).toBeGreaterThanOrEqual(area.y)
    expect(win.bounds.y + win.bounds.height).toBeLessThanOrEqual(area.y + area.height)
    handler(edge, 'open', 'bad')
    expect(win.bounds.height).toBe(320)
    handler(edge, 'open', Number.NaN)
    expect(win.bounds.height).toBe(320)
    handler(edge, 'open', undefined)
    expect(win.bounds.height).toBe(320)
    handler(edge, 'shut', undefined)
    expect(win.bounds.width).toBe(24)
    expect(win.bounds.height).toBe(72)
    handler(edge, 'open', 220)
    handler(edge, 'shut', undefined)
    handler(edge, 'open', undefined)
    expect(win.bounds.height).toBe(320)
    expect(win.show).not.toHaveBeenCalled()
    expect(win.focus).not.toHaveBeenCalled()
    const src = readModuleSource(__dirname, './coach-edge-ipc').text
    expect(src).toContain('placeWindowOn(')
    expect(src).toContain('showInactive()')
    expect(src).not.toMatch(/\.show\(/)
    expect(src).not.toMatch(/\.focus\(/)
    const placed = { setBounds: vi.fn() }
    const rect = { x: 1, y: 2, width: 344, height: 224 }
    placeWindowOn(placed, rect, 'win32')
    expect(placed.setBounds).toHaveBeenCalledTimes(2)
    expect(placed.setBounds).toHaveBeenNthCalledWith(1, rect, false)
    expect(placed.setBounds).toHaveBeenNthCalledWith(2, rect, false)
    placeWindowOn(placed, rect, 'darwin')
    expect(placed.setBounds).toHaveBeenCalledTimes(3)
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

describe('coach edge window first show and display changes (F11)', () => {
  afterEach(() => vi.useRealTimers())

  it('is not shown before ready-to-show, and is shown once at its final bounds when it comes', () => {
    handler(overlayEvent, 'state', live)
    handler(overlayEvent, 'state', live)
    expect(created[0]!.visible).toBe(false)
    created[0]!.readyToShow()
    handler(overlayEvent, 'state', live)
    expect(created[0]!.visible).toBe(true)
    expect(created[0]!.events.filter((e) => e === 'show')).toHaveLength(1)
    expect(created[0]!.events.indexOf('show')).toBeGreaterThanOrEqual(0)
    expect(created[0]!.events.slice(0, created[0]!.events.indexOf('show')).every((e) => e === 'bounds')).toBe(true)
  })

  it('falls back to a timeout when ready-to-show never comes', async () => {
    vi.useFakeTimers()
    handler(overlayEvent, 'state', live)
    await vi.advanceTimersByTimeAsync(10)
    expect(created[0]!.visible).toBe(false)
    await vi.advanceTimersByTimeAsync(1000)
    expect(created[0]!.visible).toBe(true)
  })

  it('moves onto a remaining display when the one it is on is unplugged (pointer mode)', () => {
    fakeScreenForElectron.pointer = { x: 2000, y: 400 }
    let h!: Handler
    const display = createDisplayTarget<FakeDisplay>({ screen: fakeScreenForElectron, readPref: () => null })
    display.start()
    registerCoachEdgeIpc({
      ipcMain: { handle: vi.fn((_c: string, fn: Handler) => void (h = fn)) } as never,
      authorizeSender: vi.fn() as never,
      display: display as never
    })
    h(overlayEvent, 'state', live)
    const win = created.at(-1)!
    win.readyToShow()
    expect(win.bounds.x).toBeGreaterThan(FOLD.bounds.x)
    fakeScreenForElectron.remove(FOLD)
    fakeScreenForElectron.pointer = { x: 400, y: 400 }
    const b = win.bounds
    const touches = [BUILT_IN, TOP].filter(
      (d) =>
        b.x < d.bounds.x + d.bounds.width &&
        d.bounds.x < b.x + b.width &&
        b.y < d.bounds.y + d.bounds.height &&
        d.bounds.y < b.y + b.height
    )
    expect(touches).toHaveLength(1)
    h(overlayEvent, 'state', COACH_EDGE_OFF)
  })

  it('removes its screen listeners when the window closes, and installs them once per window', () => {
    const events = ['display-added', 'display-removed', 'display-metrics-changed']
    const count = (): number[] => events.map((e) => fakeScreenForElectron.listenerCount(e))
    handler(overlayEvent, 'state', live)
    handler(overlayEvent, 'state', live)
    expect(count()).toEqual([1, 1, 1])
    handler(overlayEvent, 'state', COACH_EDGE_OFF)
    expect(count()).toEqual([0, 0, 0])
    handler(overlayEvent, 'state', live)
    expect(count()).toEqual([1, 1, 1])
    const closedHandler = created[1]!.on.mock.calls.find(([e]) => e === 'closed')![1] as () => void
    closedHandler()
    expect(count()).toEqual([0, 0, 0])
  })

  it('does not open a window for transcript lines', () => {
    handler(overlayEvent, 'lines', { listening: true, lines: [{ text: 'a fictitious sentence' }] })
    expect(created).toHaveLength(0)
  })

  it('a transcript publish does not create or show the coach, including one that is already up', () => {
    handler(overlayEvent, 'lines', { listening: true, lines: [{ text: 'a fictitious sentence' }] })
    handler(overlayEvent, 'lines', null)
    handler(overlayEvent, 'lines', {})
    handler(overlayEvent, 'lines', { lines: [] })
    expect(created).toHaveLength(0)
    handler(overlayEvent, 'state', live)
    const win = created[0]!
    win.readyToShow()
    const shows = win.events.filter((event) => event === 'show').length
    handler(overlayEvent, 'lines', { listening: true, lines: [{ text: 'still fictitious' }] })
    handler({ sender: { id: 9 } }, 'lines', { lines: [{ text: 'stranger' }] })
    expect(created).toHaveLength(1)
    expect(win.events.filter((event) => event === 'show').length).toBe(shows)
    expect(win.show).not.toHaveBeenCalled()
    expect(win.focus).not.toHaveBeenCalled()
  })

  it('a late close of a retired coach does not drop the live window', () => {
    handler(overlayEvent, 'state', live)
    const retired = created[0]!
    const closed = retired.on.mock.calls.find(([event]) => event === 'closed')?.[1] as (() => void) | undefined
    expect(closed).toEqual(expect.any(Function))
    retired.destroyed = true
    closed?.()
    handler(overlayEvent, 'state', live)
    expect(created).toHaveLength(2)
    const liveWin = created[1]!
    closed?.()
    handler(overlayEvent, 'state', live)
    expect(created).toHaveLength(2)
    expect(liveWin.destroyed).toBe(false)
  })

  it('a second registration keeps a single click-through coach window', () => {
    handler(overlayEvent, 'state', live)
    const before = created.length
    const ipcMain = { handle: vi.fn(), removeHandler: vi.fn() }
    registerCoachEdgeIpc({ ipcMain: ipcMain as never, authorizeSender: authorize as never })
    handler(overlayEvent, 'state', live)
    expect(created).toHaveLength(before)
    expect(ipcMain.removeHandler).toHaveBeenCalledWith(COACH_EDGE_IPC)
    const win = created[0]!
    expect(win.ignore[0]).toBe(true)
    expect(win.forwarded).toBe(true)
  })

  it('starts click-through and accepts the pointer only inside the coach chrome', () => {
    handler(overlayEvent, 'state', live)
    const win = created[0]!
    expect(win.ignore).toEqual([true])
    expect(win.forwarded).toBe(true)
    const stranger = { sender: { id: 9 } }
    handler(stranger, 'hit', true)
    expect(win.ignore).toEqual([true])
    handler({ sender: win.webContents }, 'hit', true)
    expect(win.ignore.at(-1)).toBe(false)
    handler({ sender: win.webContents }, 'hit', false)
    expect(win.ignore.at(-1)).toBe(true)
    expect(win.forwarded).toBe(true)
  })

  it('tears the coach down on sign-out and refuses a late publish until the session moves', () => {
    let generation = 1
    let local!: Handler
    registerCoachEdgeIpc({
      ipcMain: { handle: vi.fn((_c: string, fn: Handler) => void (local = fn)) } as never,
      authorizeSender: vi.fn() as never,
      sessionGeneration: () => generation
    })
    local(overlayEvent, 'state', live)
    const before = created.length
    expect(before).toBeGreaterThan(0)
    expect(typeof coachEdgeIpc.revokeCoachSurface).toBe('function')
    coachEdgeIpc.revokeCoachSurface()
    expect(created.at(-1)!.destroyed).toBe(true)
    local(overlayEvent, 'state', live)
    expect(created).toHaveLength(before)
    generation = 2
    local(overlayEvent, 'state', live)
    expect(created).toHaveLength(before + 1)
    expect(created.at(-1)!.destroyed).toBe(false)
  })

  it('stays closed when the generation moves again without a sign-in', () => {
    let generation = 2
    let signedIn = true
    let local!: Handler
    registerCoachEdgeIpc({
      ipcMain: { handle: vi.fn((_c: string, fn: Handler) => void (local = fn)) } as never,
      authorizeSender: vi.fn() as never,
      sessionGeneration: () => generation,
      signedIn: () => signedIn
    })
    local(overlayEvent, 'state', live)
    const before = created.length
    expect(before).toBeGreaterThan(0)
    generation = 3
    coachEdgeIpc.revokeCoachSurface()
    expect(created.at(-1)!.destroyed).toBe(true)
    generation = 4
    signedIn = false
    local(overlayEvent, 'state', live)
    expect(created).toHaveLength(before)
  })

  it('refuses open, shut, hit and act on a live window once signed out again', () => {
    let generation = 2
    let signedIn = true
    let local!: Handler
    registerCoachEdgeIpc({
      ipcMain: { handle: vi.fn((_c: string, fn: Handler) => void (local = fn)) } as never,
      authorizeSender: vi.fn() as never,
      sessionGeneration: () => generation,
      signedIn: () => signedIn
    })
    local(overlayEvent, 'state', live)
    generation = 3
    coachEdgeIpc.revokeCoachSurface()
    generation = 4
    signedIn = true
    local(overlayEvent, 'state', live)
    const win = created.at(-1)!
    expect(win.destroyed).toBe(false)
    const eventsBefore = win.events.length
    const ignoreBefore = win.ignore.length
    signedIn = false
    const edge = { sender: win.webContents }
    local(edge, 'open', 400)
    local(edge, 'shut', null)
    local(edge, 'hit', true)
    local(edge, 'act', 'hide-it')
    expect(win.events).toHaveLength(eventsBefore)
    expect(win.ignore).toHaveLength(ignoreBefore)
    expect(overlayEvent.sender.send).not.toHaveBeenCalled()
    signedIn = true
    generation = 5
    local(edge, 'open', 400)
    expect(win.events.length).toBeGreaterThan(eventsBefore)
    expect(created.filter((item) => !item.destroyed)).toHaveLength(1)
  })

  it('passes the live profile into the coach registration', () => {
    const wiring = readModuleSource(__dirname, '../lifecycle/live-coach-wiring').text
    expect(wiring).toContain('signedIn: () => authStatus().signedIn')
    expect(wiring).not.toContain('signedIn: () => requireAuth()')
  })

  it('syncContentProtection immediately updates setContentProtection and pushes updated badge state to the coach renderer', () => {
    let local!: Handler
    const handle = registerCoachEdgeIpc({
      ipcMain: { handle: vi.fn((_c: string, fn: Handler) => void (local = fn)), removeHandler: vi.fn() } as never,
      authorizeSender: vi.fn() as never
    })
    settings = { contentProtection: false, onboardingDone: true }
    local(overlayEvent, 'state', { ...live, contentProtection: false })
    const win = created.at(-1)!
    expect(win.protection).toBe(false)
    win.sent.length = 0

    // Turning Eye back to Invisible immediately updates native protection and pushes contentProtection: true.
    settings = { contentProtection: true, onboardingDone: true }
    handle.syncContentProtection()
    expect(win.protection).toBe(true)
    expect(win.sent.at(-1)).toEqual([COACH_EDGE_STATE, expect.objectContaining({ contentProtection: true })])

    // Main-process sync event triggers the exact same immediate sync in reverse.
    win.sent.length = 0
    settings = { contentProtection: false, onboardingDone: true }
    process.emit(COACH_EDGE_SYNC_CP_EVENT as never)
    expect(win.protection).toBe(false)
    expect(win.sent.at(-1)).toEqual([COACH_EDGE_STATE, expect.objectContaining({ contentProtection: false })])

    handle.dispose()
    expect(win.destroyed).toBe(true)
  })

  it('disables click-through on open, restores click-through on shut, stamps openRequestSeq before loading finishes, and unsubscribes display listener on dispose', () => {
    const unsubscribeDisplay = vi.fn()
    let local!: Handler
    const handle = registerCoachEdgeIpc({
      ipcMain: { handle: vi.fn((_c: string, fn: Handler) => void (local = fn)), removeHandler: vi.fn() } as never,
      authorizeSender: vi.fn() as never,
      display: {
        current: () => BUILT_IN as never,
        displayFor: () => BUILT_IN as never,
        onChange: () => unsubscribeDisplay
      }
    })

    local(overlayEvent, 'state', live)
    const win = created.at(-1)!
    // Simulate window still loading when programmatic open arrives.
    let loading = true
    win.webContents.isLoading = () => loading
    win.sent.length = 0

    local(overlayEvent, 'open', 400)
    expect(win.ignore.at(-1)).toBe(false)
    expect(win.sent).toHaveLength(0)

    // did-finish-load delivers latest with openRequestSeq already stamped.
    loading = false
    const finishLoad = win.webContents.on.mock.calls.find(([ev]) => ev === 'did-finish-load')?.[1] as
      | (() => void)
      | undefined
    expect(finishLoad).toEqual(expect.any(Function))
    finishLoad?.()
    expect(win.sent.at(-1)).toEqual([COACH_EDGE_STATE, expect.objectContaining({ openRequestSeq: 1 })])

    // Shut restores click-through with mouse-move forwarding.
    const edge = { sender: win.webContents }
    local(edge, 'shut', undefined)
    expect(win.ignore.at(-1)).toBe(true)
    expect(win.forwarded).toBe(true)

    // Edge-initiated open also disables click-through.
    local(edge, 'open', 360)
    expect(win.ignore.at(-1)).toBe(false)

    handle.dispose()
    expect(unsubscribeDisplay).toHaveBeenCalledOnce()
  })
})
