import { beforeEach, describe, expect, it, vi } from 'vitest'

const calls: string[] = []
let editsFail = false

vi.mock('../meeting-files', () => ({
  removeMeetingFile: vi.fn(async () => void calls.push('meeting')),
  editMeetingIndex: vi.fn(async () => undefined)
}))
vi.mock('./meeting-deletion', () => ({ deleteMemoryForLocalMeeting: vi.fn(async () => undefined) }))
vi.mock('../features/meeting-record/default-deps', () => ({
  defaultRecordEditsDeps: {
    read: async () => null,
    decode: () => null,
    write: async () => undefined,
    remove: async (path: string) => {
      calls.push('edits')
      if (editsFail) throw new Error('EBUSY')
      void path
    }
  }
}))

import { onMeetingDeleted } from '../meeting-deleted-listeners'
import { deleteMeetingWithMemoryPropagation } from './delete-propagation'

describe('deleting a meeting tells the data kept under its name (voice data)', () => {
  it('notifies listeners with the deleted file, and a throwing listener does not fail the delete', async () => {
    const seen: string[] = []
    onMeetingDeleted(() => {
      throw new Error('listener failed')
    })
    onMeetingDeleted((file) => void seen.push(file))
    expect(await deleteMeetingWithMemoryPropagation('/synthetic', 'gone.md')).toEqual({ ok: true })
    expect(seen).toEqual(['gone.md'])
  })
})

describe('deleting a meeting removes its record edits (G78)', () => {
  beforeEach(() => {
    calls.length = 0
    editsFail = false
  })

  it('deleting a meeting removes its record edits', async () => {
    expect(await deleteMeetingWithMemoryPropagation('/synthetic', 'a.md')).toEqual({ ok: true })
    expect(calls).toEqual(['meeting', 'edits'])
  })

  it('edits removal failure does not fail the delete', async () => {
    editsFail = true
    expect(await deleteMeetingWithMemoryPropagation('/synthetic', 'a.md')).toEqual({ ok: true })
  })
})
