import { beforeEach, describe, expect, it, vi } from 'vitest'
import { COACH_EDGE_IPC, COACH_EDGE_OFF, COACH_EDGE_QUIET } from '@shared/coach-edge'

vi.mock('electron', () => ({
  BrowserWindow: class {},
  screen: { getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 800, height: 600 } }), getAllDisplays: () => [], getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 800, height: 600 } }), on: vi.fn(), removeListener: vi.fn() }
}))
vi.mock('../windows/coach-window', () => ({
  createCoachWindow: vi.fn()
}))
vi.mock('../store', () => ({ getSettings: () => ({ contentProtection: true, onboardingDone: true }) }))
vi.mock('../dev-env', () => ({ devEnv: () => undefined, devToolsEnabled: () => false }))

import { createCoachWindow } from '../windows/coach-window'
import { registerCoachEdgeIpc } from './coach-edge-ipc'

type Handler = (event: unknown, op: unknown, payload: unknown) => unknown
let handler: Handler
const overlayEvent = { sender: { id: 1, isDestroyed: () => false, send: vi.fn() } }
const live = { enabled: true, contentProtection: true, listening: true }

beforeEach(() => {
  vi.mocked(createCoachWindow).mockClear()
  const ipcMain = { handle: vi.fn((_c: string, h: Handler) => void (handler = h)) }
  registerCoachEdgeIpc({ ipcMain: ipcMain as never, authorizeSender: vi.fn() as never })
  expect(ipcMain.handle).toHaveBeenCalledWith(COACH_EDGE_IPC, expect.any(Function))
})

describe('the right-edge dock is the coach', () => {
  it('does not open a second coach window for a live view, a recap, or quiet', () => {
    handler(overlayEvent, 'state', live)
    handler(overlayEvent, 'state', { enabled: false, recap: true, brief: { shown: true, loading: false, result: null } })
    handler(overlayEvent, 'state', COACH_EDGE_QUIET)
    handler(overlayEvent, 'state', COACH_EDGE_OFF)
    expect(createCoachWindow).not.toHaveBeenCalled()
  })
})
