import { describe, expect, it } from 'vitest'
import { readModuleSource } from '../../../test-helpers/module-source'
import { commandMicTrackConstraints } from './use-command-mic'

describe('Windows command microphone constraints', () => {
  it('prefers ideal mono processing on Windows and keeps exact constraints elsewhere', () => {
    expect(commandMicTrackConstraints(true)).toEqual({
      autoGainControl: { ideal: true },
      channelCount: { ideal: 1 },
      echoCancellation: { ideal: true },
      noiseSuppression: { ideal: true }
    })
    expect(commandMicTrackConstraints(false)).toEqual({
      autoGainControl: true,
      channelCount: 1,
      echoCancellation: true,
      noiseSuppression: true
    })
  })

  it('opens the command microphone through that decision', () => {
    const source = readModuleSource(__dirname, './use-command-mic').text
    expect(source).toContain('commandMicTrackConstraints(commandMicUsesWindows())')
    expect(source).not.toContain('COMMAND_MIC_CONSTRAINTS')
  })
})
