import { describe, expect, it } from 'vitest'
import { HISTORY_LABEL, PAUSE_MEETING_LABEL, RESUME_MEETING_LABEL, STOP_MEETING_LABEL } from './meeting-labels'

describe('meeting control labels', () => {
  it('uses one end label, one live pause pair, and one History name', () => {
    expect(STOP_MEETING_LABEL).toBe('Stop meeting')
    expect(PAUSE_MEETING_LABEL).toBe('Pause meeting')
    expect(RESUME_MEETING_LABEL).toBe('Resume meeting')
    expect(HISTORY_LABEL).toBe('History')
    expect(new Set([STOP_MEETING_LABEL, PAUSE_MEETING_LABEL, RESUME_MEETING_LABEL, HISTORY_LABEL]).size).toBe(4)
  })
})
