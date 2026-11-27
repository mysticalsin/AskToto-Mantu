import { describe, expect, it } from 'vitest'
import { readModuleSource } from '../test-helpers/module-source'

describe('one IPC registration per channel', () => {
  it('registers the air click-through channel once, and that handler checks the main window', () => {
    const index = readModuleSource(__dirname, './index').text
    const air = readModuleSource(__dirname, './ipc/overlay-air-ipc').text
    expect(index.match(/registerOverlayAirIpc\(/g)).toHaveLength(1)
    expect(index.match(/import \{ registerOverlayAirIpc \}/g)).toHaveLength(1)
    expect(air.match(/ipcMain\.handle\(IPC\.windowAirClickThrough/g)).toHaveLength(1)
    expect(air).toContain('deps.assertMainWindow(event)')
    expect(index).not.toMatch(/ipcMain\.handle\(IPC\.windowAirClickThrough/)
  })
})
