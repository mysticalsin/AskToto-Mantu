import { describe, expect, it, vi, type Mock } from 'vitest'
import {
  WORKSPACE_PIN_OPTIONS,
  pinWindowOnAllWorkspaces,
  reassertWindowOnAllWorkspaces
} from './overlay-workspace-pinning'

type WorkspacePin = (
  visible: boolean,
  options: { visibleOnFullScreen: boolean; skipTransformProcessType?: boolean }
) => void

function fakeWindow(): { setVisibleOnAllWorkspaces: Mock<WorkspacePin> } {
  return { setVisibleOnAllWorkspaces: vi.fn<WorkspacePin>() }
}

describe('pinWindowOnAllWorkspaces', () => {
  it('pins each macOS window once even when its overlay state is reapplied', () => {
    const overlay = fakeWindow()

    pinWindowOnAllWorkspaces(overlay, 'darwin')
    pinWindowOnAllWorkspaces(overlay, 'darwin')

    expect(overlay.setVisibleOnAllWorkspaces).toHaveBeenCalledTimes(1)
    expect(overlay.setVisibleOnAllWorkspaces).toHaveBeenCalledWith(true, WORKSPACE_PIN_OPTIONS)
    expect(WORKSPACE_PIN_OPTIONS).toEqual({ visibleOnFullScreen: true, skipTransformProcessType: true })
  })

  it('waits until the window is shown before pinning, then pins on that show', () => {
    const overlay = fakeWindow()
    let shown = false
    let onShow: (() => void) | null = null
    const hidden = {
      ...overlay,
      isVisible: () => shown,
      once: (_event: 'show', listener: () => void) => {
        onShow = listener
      }
    }

    pinWindowOnAllWorkspaces(hidden, 'darwin')
    pinWindowOnAllWorkspaces(hidden, 'darwin')
    expect(overlay.setVisibleOnAllWorkspaces).not.toHaveBeenCalled()

    shown = true
    if (onShow) (onShow as () => void)()
    expect(overlay.setVisibleOnAllWorkspaces).toHaveBeenCalledTimes(1)
    expect(overlay.setVisibleOnAllWorkspaces).toHaveBeenCalledWith(true, WORKSPACE_PIN_OPTIONS)
  })

  it('reasserts the pin when the app is activated again', () => {
    const overlay = fakeWindow()
    reassertWindowOnAllWorkspaces(overlay, 'darwin')
    reassertWindowOnAllWorkspaces(overlay, 'darwin')
    expect(overlay.setVisibleOnAllWorkspaces).toHaveBeenCalledTimes(2)
    expect(overlay.setVisibleOnAllWorkspaces).toHaveBeenCalledWith(true, WORKSPACE_PIN_OPTIONS)
  })

  it('pins a replacement window independently', () => {
    const first = fakeWindow()
    const replacement = fakeWindow()

    pinWindowOnAllWorkspaces(first, 'darwin')
    pinWindowOnAllWorkspaces(replacement, 'darwin')

    expect(first.setVisibleOnAllWorkspaces).toHaveBeenCalledTimes(1)
    expect(replacement.setVisibleOnAllWorkspaces).toHaveBeenCalledTimes(1)
  })

  it('does not apply a macOS workspace transition on Windows', () => {
    const overlay = fakeWindow()

    pinWindowOnAllWorkspaces(overlay, 'win32')

    expect(overlay.setVisibleOnAllWorkspaces).not.toHaveBeenCalled()
  })
})
