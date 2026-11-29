import { describe, expect, it } from 'vitest'
import { autoRecordBlockedBody } from './meeting-autostart-host'

describe('auto record blocked notice', () => {
  it('names System Settings only on a Mac', () => {
    expect(autoRecordBlockedBody('darwin')).toMatch(/System Settings/)
    expect(autoRecordBlockedBody('win32')).not.toMatch(/System Settings/)
    expect(autoRecordBlockedBody('linux')).toBe(
      'Allow microphone access on this computer to record meetings automatically.'
    )
  })
})
