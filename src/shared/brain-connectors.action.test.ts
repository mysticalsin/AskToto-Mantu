import { describe, expect, it } from 'vitest'
import { pickActionTool } from './brain-connectors'

describe("the coach's action proposal", () => {
  it('uses a tool that records something, not the first one listed', () => {
    expect(pickActionTool(['search_notes', 'delete_meeting', 'create_note'])).toBe('create_note')
  })
  it('proposes nothing when no tool records', () => {
    expect(pickActionTool(['search', 'get_record', 'delete_note'])).toBeNull()
  })
})
