import { describe, expect, it, vi } from 'vitest'
import { IPC } from '@shared/ipc'
import { registerOverlayAirIpc } from './overlay-air-ipc'

describe('registerOverlayAirIpc', () => {
  function setup(gate: (event: unknown) => void = () => {}) {
    let handler: ((event: unknown, air: unknown) => void) | undefined
    const reports: boolean[] = []
    registerOverlayAirIpc({
      ipcMain: { handle: vi.fn((channel: string, fn: typeof handler) => channel === IPC.windowAirClickThrough && (handler = fn)) } as never,
      assertMainWindow: gate as never,
      setPointerOverAir: (air) => reports.push(air)
    })
    if (!handler) throw new Error('handler not registered')
    return { call: handler, reports }
  }

  it('passes only a literal true through; anything else means the pointer is over the widget', () => {
    const { call, reports } = setup()
    for (const value of [true, false, 'true', 1, null, undefined, { air: true }]) call({}, value)
    expect(reports).toEqual([true, false, false, false, false, false, false])
  })

  it('a sender outside the main window is refused before anything changes', () => {
    const { call, reports } = setup(() => {
      throw new Error('not the main window')
    })
    expect(() => call({}, true)).toThrow('not the main window')
    expect(reports).toEqual([])
  })
})
