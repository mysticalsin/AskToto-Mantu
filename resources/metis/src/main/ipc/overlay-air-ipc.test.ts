import { describe, expect, it, vi } from 'vitest'
import { IPC } from '@shared/ipc'
import { readModuleSource } from '../../test-helpers/module-source'
import { registerOverlayAirIpc } from './overlay-air-ipc'

describe('registerOverlayAirIpc', () => {
  function setup(gate: (event: unknown) => void = () => undefined) {
    let handler: ((event: unknown, air: unknown) => void) | undefined
    const reports: boolean[] = []
    const handle = vi.fn((channel: string, fn: typeof handler) => {
      if (channel === IPC.windowAirClickThrough) handler = fn
    })
    registerOverlayAirIpc({
      ipcMain: { handle } as never,
      assertMainWindow: gate as never,
      setPointerOverAir: (air) => reports.push(air)
    })
    if (!handler) throw new Error('handler not registered')
    return { call: handler, reports, handle }
  }

  it('coerces the payload to a boolean and treats only a literal true as air', () => {
    const { call, reports, handle } = setup()
    expect(handle).toHaveBeenCalledWith(IPC.windowAirClickThrough, expect.any(Function))
    for (const value of [true, false, 'true', 1, 0, '', null, undefined, { air: true }, [true]]) call({}, value)
    expect(reports).toEqual([true, false, false, false, false, false, false, false, false, false])
  })

  it('a sender outside the main window is refused before anything changes', () => {
    const { call, reports } = setup(() => {
      throw new Error('not the main window')
    })
    expect(() => call({ sender: 'other' }, true)).toThrow('not the main window')
    expect(reports).toEqual([])
  })

  it('the channel is the shared window air name', () => {
    const ipc = readModuleSource(__dirname, '../../shared/ipc').text
    expect(ipc).toContain("windowAirClickThrough: 'window:airClickThrough'")
    expect(IPC.windowAirClickThrough).toBe('window:airClickThrough')
  })
})
