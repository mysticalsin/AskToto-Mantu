import { describe, expect, it } from 'vitest'
import { micMeterDeniedNote } from './os-settings-copy'

describe('mic meter when the microphone is denied', () => {
  it('names the Mac and Windows panes and offers the one button that opens them', () => {
    const mac = micMeterDeniedNote('mac')
    const windows = micMeterDeniedNote('windows')
    expect(mac.button).toBe('Open System Settings')
    expect(mac.text).toContain('System Settings › Privacy & Security › Microphone')
    expect(windows.button).toBe('Open Settings')
    expect(windows.text).toContain('Settings › Privacy & security › Microphone')
  })

  it('does not offer a settings button on Linux, and says there is no page', () => {
    const linux = micMeterDeniedNote('linux')
    expect(linux.button).toBeNull()
    expect(linux.text).toBe(
      'Microphone access is off for Métis. There is no settings page for this on this computer.'
    )
    expect(linux.text).not.toContain('System Settings')
  })
})
