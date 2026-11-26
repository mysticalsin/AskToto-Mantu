import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  settings: { encryptTranscripts: false },
  saveNote: vi.fn(),
  auditLog: vi.fn(),
  appendTimeSavedEvent: vi.fn(),
  scheduleRebuild: vi.fn()
}))
vi.mock('./store', () => ({ getSettings: () => mocks.settings }))
vi.mock('./transcripts', () => ({ saveNote: mocks.saveNote }))
vi.mock('./logger', () => ({ auditLog: mocks.auditLog }))
vi.mock('./time-saved-log', () => ({ appendTimeSavedEvent: mocks.appendTimeSavedEvent }))
vi.mock('./graphify', () => ({ scheduleRebuild: mocks.scheduleRebuild }))

import { saveNoteWithEffects } from './note-save'

const note = { title: 'T', mode: 'general', question: 'Q', answer: 'word '.repeat(400) }

beforeEach(() => {
  vi.clearAllMocks()
  mocks.settings = { encryptTranscripts: false }
  mocks.saveNote.mockResolvedValue('/notes/n.md')
  mocks.scheduleRebuild.mockResolvedValue(undefined)
})

describe('saveNoteWithEffects (shared by note:save and artifacts:saveAnswerNote)', () => {
  it('saves with the current settings, audits the mode, credits time, schedules a rebuild', async () => {
    expect(await saveNoteWithEffects(note)).toEqual({ path: '/notes/n.md', encrypted: false })
    expect(mocks.saveNote).toHaveBeenCalledWith(mocks.settings, note)
    expect(mocks.auditLog).toHaveBeenCalledWith('note.saved', { mode: 'general' })
    expect(mocks.appendTimeSavedEvent).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'note-taking', ids: { note: '/notes/n.md' } })
    )
    expect(mocks.scheduleRebuild).toHaveBeenCalledOnce()
  })

  it('reports an encrypted save and produces no side effect when saving throws', async () => {
    mocks.settings = { encryptTranscripts: true }
    expect((await saveNoteWithEffects(note)).encrypted).toBe(true)
    vi.clearAllMocks()
    mocks.saveNote.mockRejectedValueOnce(new Error('boom'))
    await expect(saveNoteWithEffects(note)).rejects.toThrow('boom')
    expect(mocks.auditLog).not.toHaveBeenCalled()
    expect(mocks.scheduleRebuild).not.toHaveBeenCalled()
  })
})
