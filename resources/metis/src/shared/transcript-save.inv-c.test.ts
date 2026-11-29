import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, SettingsSchema } from './ipc'

describe('INV-51 auto-save flag', () => {
  it('INV-51 an omitted autoSaveTranscripts key means save, matching Stop', () => {
    expect(DEFAULT_SETTINGS.autoSaveTranscripts).toBe(true)
    const { autoSaveTranscripts: _omit, ...rest } = DEFAULT_SETTINGS
    expect(SettingsSchema.parse(rest).autoSaveTranscripts).toBe(true)
  })
})
