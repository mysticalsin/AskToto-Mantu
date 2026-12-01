/**
 * MF-101: Meetings → Export stays on "Exporting…" because the save dialog is sheeted onto the overlay.
 * A sheet on that click-through, content-protected, always-on-top window never appears, and the
 * promise never settles. The host must open both dialogs through the overlay-safe presenter.
 */
import { describe, expect, it } from 'vitest'
import { readModuleSource } from '../../test-helpers/module-source'

const host = readModuleSource(__dirname, './data-rights-host').text

describe('Meetings export dialog is not a sheet on the overlay (MF-101)', () => {
  it('opens the save dialog and the confirm box off the focused window', () => {
    expect(host).toMatch(/showOverlaySaveDialog/)
    expect(host).toMatch(/showOverlayMessageBox/)
    expect(host).not.toMatch(/getFocusedWindow/)
    expect(host).not.toMatch(/dialog\.showSaveDialog/)
    expect(host).not.toMatch(/dialog\.showMessageBox/)
  })
})
