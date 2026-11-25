import { describe, expect, it } from 'vitest'
import { BaseSettingsSchema, DEFAULT_SETTINGS } from './ipc'

describe('Ask privacy defaults', () => {
  it('keeps follow-up context in memory by default but does not save chats to disk', () => {
    expect(DEFAULT_SETTINGS.askFollowUpMemory).toBe(true)
    expect(DEFAULT_SETTINGS.askSaveConversations).toBe(false)
    expect(BaseSettingsSchema.shape.askFollowUpMemory.parse(undefined)).toBe(true)
    expect(BaseSettingsSchema.shape.askSaveConversations.parse(undefined)).toBe(false)
  })
})
