import { describe, expect, it, vi } from 'vitest'

vi.mock('electron')
vi.mock('./auth', () => ({ getGraphToken: async () => null }))
vi.mock('./logger', () => ({
  auditLog: vi.fn(),
  mainLog: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() }
}))

import { currentTeamsJoinUrl } from './teams-meeting-notice'

const NOW = Date.parse('2026-11-24T10:00:00Z')
const running = (joinUrl: string, extra: Record<string, unknown> = {}) => ({
  start: { dateTime: '2026-11-24T09:45:00' },
  end: { dateTime: '2026-11-24T10:30:00' },
  onlineMeeting: { joinUrl },
  ...extra
})

// A recording with no invite of its own must never write in the chat of a meeting the person is not in.
describe('which meeting chat may be written to', () => {
  it('ignores a meeting the person declined', () => {
    expect(currentTeamsJoinUrl([running('a', { responseStatus: { response: 'declined' } })], NOW)).toBeNull()
  })

  it('ignores an all day event that carries a meeting link', () => {
    expect(currentTeamsJoinUrl([running('a', { isAllDay: true })], NOW)).toBeNull()
  })

  it('still finds the accepted meeting beside a declined one', () => {
    const rows = [running('a', { responseStatus: { response: 'declined' } }), running('b')]
    expect(currentTeamsJoinUrl(rows, NOW)).toBe('b')
  })
})
