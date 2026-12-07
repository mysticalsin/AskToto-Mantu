import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { meetingAudioBase } from './meeting-audio-root'

describe('meeting audio root', () => {
  it('uses the non-roaming local folder on Windows and userData elsewhere', () => {
    expect(meetingAudioBase('/u/AppData/Roaming/Metis', 'win32', '/u/AppData/Local')).toBe(
      join('/u/AppData/Local', 'Metis')
    )
    expect(meetingAudioBase('/u/Metis', 'darwin', '/u/AppData/Local')).toBe('/u/Metis')
    expect(meetingAudioBase('/u/Roaming/Metis', 'win32', null)).toBe('/u/Roaming/Metis')
  })
})
