import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { IpcMainInvokeEvent } from 'electron'
import { SPEECH_ROUTE_IPC, speechRouteAfterSwitch } from '@shared/speech-route'
import { resetSpeechRoutes, speechRouteFor } from '../features/meetings/speech-route-store'
import { registerSpeechRouteIpc } from './speech-route-ipc'

type Handler = (event: IpcMainInvokeEvent, raw: unknown) => boolean

function setup() {
  const handlers = new Map<string, Handler>()
  const removed: string[] = []
  const audit = vi.fn()
  const assertMainWindow = vi.fn()
  const unregister = registerSpeechRouteIpc({
    ipcMain: {
      handle: (channel: string, handler: Handler) => void handlers.set(channel, handler),
      removeHandler: (channel: string) => void removed.push(channel)
    },
    assertMainWindow,
    audit
  })
  return { handler: handlers.get(SPEECH_ROUTE_IPC.switched)!, audit, assertMainWindow, unregister, removed }
}

beforeEach(() => resetSpeechRoutes())

describe('speech route IPC', () => {
  it('audits a mid-meeting switch with closed words only and remembers the route', () => {
    const { handler, audit, assertMainWindow } = setup()
    const ok = handler({} as IpcMainInvokeEvent, {
      startedAt: 1_700_000_000_000,
      phase: 'mid',
      code: 'TRANSPORT',
      fromMs: 60_000
    })
    expect(ok).toBe(true)
    expect(assertMainWindow).toHaveBeenCalledOnce()
    expect(audit).toHaveBeenCalledExactlyOnceWith('speech.route.fallback', {
      from: 'cloud',
      to: 'parakeet',
      phase: 'mid',
      code: 'TRANSPORT'
    })
    expect(speechRouteFor(1_700_000_000_000)).toEqual(speechRouteAfterSwitch(60_000))
  })

  it('records a start-phase switch as on-device from the start', () => {
    const { handler, audit } = setup()
    handler({} as IpcMainInvokeEvent, { startedAt: 5, phase: 'start', code: 'NOT_READY', fromMs: 900 })
    expect(audit.mock.calls[0]?.[1]).toMatchObject({ phase: 'start', code: 'NOT_READY' })
    expect(speechRouteFor(5)).toEqual(speechRouteAfterSwitch(0))
  })

  it('audits without a route when the renderer has no meeting start', () => {
    const { handler, audit } = setup()
    expect(handler({} as IpcMainInvokeEvent, { phase: 'mid', code: 'TIMEOUT', fromMs: 1 })).toBe(true)
    expect(audit).toHaveBeenCalledOnce()
  })

  it.each([
    { phase: 'mid', code: 'CONSENT', fromMs: 1 },
    { phase: 'mid', code: 'TRANSPORT', fromMs: 1, text: 'hello' },
    { phase: 'later', code: 'TRANSPORT', fromMs: 1 },
    { phase: 'mid', code: 'TRANSPORT', fromMs: -1 },
    null,
    'TRANSPORT'
  ])('refuses %j without an audit or a route', (raw) => {
    const { handler, audit } = setup()
    expect(handler({} as IpcMainInvokeEvent, raw)).toBe(false)
    expect(audit).not.toHaveBeenCalled()
  })

  it('does not let a broken audit block the meeting', () => {
    const { handler, audit } = setup()
    audit.mockImplementation(() => {
      throw new Error('disk full')
    })
    expect(handler({} as IpcMainInvokeEvent, { startedAt: 9, phase: 'mid', code: 'AUTH', fromMs: 3 })).toBe(true)
    expect(speechRouteFor(9)).toBeDefined()
  })

  it('unregisters its one channel', () => {
    const { unregister, removed } = setup()
    unregister()
    expect(removed).toEqual([SPEECH_ROUTE_IPC.switched])
  })
})
