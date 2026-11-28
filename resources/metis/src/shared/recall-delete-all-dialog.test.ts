import { describe, expect, it } from 'vitest'
import { deleteAllMeetingsDialog } from './recall-delete-all-dialog'

describe('delete-all confirm', () => {
  it('names the saved meetings when some exist', () => {
    const one = deleteAllMeetingsDialog(1)
    expect(one.title).toBe('Delete saved meetings')
    expect(one.message).toBe('Delete all 1 saved meeting?')
    expect(one.detail).toContain('every saved transcript')
    expect(one.confirm).toBe('Delete meetings')
    expect(deleteAllMeetingsDialog(2).message).toBe('Delete all 2 saved meetings?')
  })

  it('does not say transcripts will be removed when none are saved', () => {
    const none = deleteAllMeetingsDialog(0)
    expect(none.title).toBe('Notes and graph')
    expect(none.message).toBe('There is no saved meeting. Delete notes and the knowledge graph on this device?')
    expect(none.detail).toContain('No saved transcript was found.')
    expect(none.detail).not.toContain('every saved transcript')
    expect(none.confirm).toBe('Delete notes and graph')
  })
})
