import { beforeEach, describe, expect, it, vi } from 'vitest'

const automationStatus = vi.hoisted(() => vi.fn(async (): Promise<'granted' | null> => 'granted'))
const accessibilityTrusted = vi.hoisted(() => vi.fn(() => true))
const packaged = vi.hoisted(() => ({ value: false }))
const createDesktopPermissionProbes = vi.hoisted(() =>
  vi.fn(() => ({
    accessibilityTrusted,
    automationStatus,
    appInstalled: async () => null
  }))
)

vi.mock('../../desktop-permission-probes', () => ({
  createDesktopPermissionProbes
}))
vi.mock('../../dev-env', () => ({
  isPackagedBuild: () => packaged.value
}))

import { bindMeetingUiRuntimeForTests, currentMeetingUiRuntime } from './meeting-ui-gate'

describe('meeting UI runtime gate', () => {
  beforeEach(() => {
    automationStatus.mockReset()
    automationStatus.mockResolvedValue('granted')
    accessibilityTrusted.mockReset()
    accessibilityTrusted.mockReturnValue(true)
    createDesktopPermissionProbes.mockClear()
    packaged.value = false
    bindMeetingUiRuntimeForTests(null)
  })

  it('reads Automation with ask false and never asks', async () => {
    const runtime = currentMeetingUiRuntime()
    expect(runtime.packaged).toBe(false)
    await expect(runtime.osProbe.automationStatus?.('com.apple.systemevents')).resolves.toBe('granted')
    expect(automationStatus).toHaveBeenCalledWith('com.apple.systemevents', { ask: false })
    expect(createDesktopPermissionProbes).toHaveBeenCalledTimes(1)
    currentMeetingUiRuntime()
    expect(createDesktopPermissionProbes).toHaveBeenCalledTimes(1)
  })

  it('maps a null or thrown Automation probe to unknown and a thrown Accessibility probe to false', async () => {
    automationStatus.mockResolvedValueOnce(null)
    const missing = currentMeetingUiRuntime()
    await expect(missing.osProbe.automationStatus?.('com.apple.systemevents')).resolves.toBe('unknown')

    bindMeetingUiRuntimeForTests(null)
    automationStatus.mockRejectedValueOnce(new Error('helper crashed'))
    const thrown = currentMeetingUiRuntime()
    await expect(thrown.osProbe.automationStatus?.('com.apple.systemevents')).resolves.toBe('unknown')

    bindMeetingUiRuntimeForTests(null)
    accessibilityTrusted.mockImplementationOnce(() => {
      throw new Error('ax failed')
    })
    const ax = currentMeetingUiRuntime()
    expect(ax.osProbe.accessibilityTrusted?.()).toBe(false)
  })

  it('uses the packaged flag from the app, fail closed when the test pin says so', () => {
    packaged.value = true
    expect(currentMeetingUiRuntime().packaged).toBe(true)
  })
})
