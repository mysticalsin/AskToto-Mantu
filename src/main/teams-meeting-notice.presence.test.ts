import { describe, expect, it, vi } from 'vitest'

vi.mock('electron')
vi.mock('./auth', () => ({ getGraphToken: async () => null }))
vi.mock('./logger', () => ({
  auditLog: vi.fn(),
  mainLog: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() }
}))
vi.mock('./teams-meeting-presence', () => ({
  tryTeamsPresenceJoin: async () => ({ status: 'pending-leave-blocked' })
}))

import { tellTeamsMeetingChat } from './teams-meeting-notice'

// The join was skipped, so the room has not been told: the chat notice path runs and the person gets its line.
describe('a presence join held back by an unfinished leave', () => {
  it('is not counted as a posted notice', async () => {
    expect(await tellTeamsMeetingChat(true)).not.toBe('posted')
  })
})
