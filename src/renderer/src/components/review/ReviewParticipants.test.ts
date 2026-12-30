import { afterEach, describe, expect, it, vi } from 'vitest'
import { mountComponent } from '../../test-helpers/hook-runtime'
import { collectReviewParticipants, ReviewParticipantsChip } from './ReviewParticipants'

vi.mock('react', async (original) => {
  const { installHookRuntime } = await import('../../test-helpers/hook-runtime')
  return installHookRuntime(await original<typeof import('react')>())
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('collectReviewParticipants', () => {
  it('merges named speakers and Outlook invitation attendees while skipping anonymous placeholders', () => {
    const names = collectReviewParticipants(
      [{ name: 'Speaker 1' }, { name: 'Marie Laurent' }, { name: 'You' }, { name: 'Speaker A' }],
      ['Marie Laurent', 'Paul Martin', 'Speaker 2']
    )
    expect(names).toEqual(['Marie Laurent', 'Paul Martin'])
  })
})

describe('ReviewParticipantsChip', () => {
  it('asks for the invitees of the recording on the page, by its start time', () => {
    const meetingActiveAttendees = vi.fn(async () => ({ attendees: [] }))
    vi.stubGlobal('window', { toto: { meetingActiveAttendees } })
    vi.useFakeTimers()
    mountComponent(ReviewParticipantsChip, { lines: [], isPastMeeting: false, startedAt: 1_700_000_000_000 })
    expect(meetingActiveAttendees).toHaveBeenCalledWith(1_700_000_000_000)
  })
})
