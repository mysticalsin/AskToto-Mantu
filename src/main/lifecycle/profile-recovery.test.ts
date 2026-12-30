import { beforeEach, describe, expect, it, vi } from 'vitest'

const steps = vi.hoisted(() => ({ done: [] as string[], outOfReach: null as 'silent' | 'back' | null }))
const showMessageBox = vi.hoisted(() => vi.fn())
vi.mock('electron', () => ({ dialog: { showMessageBox } }))
vi.mock('../secrets', () => ({ masterKeyOutOfReach: () => steps.outOfReach }))
vi.mock('../store', () => ({
  archiveEncryptedProfile: () => {
    steps.done.push('archive')
    return { backupDir: '/synthetic/.metis-recovery-a', files: ['settings.json'] }
  }
}))
vi.mock('../profile-recovery-files', () => ({
  setAsideSealedMemos: async (archive: object) => {
    steps.done.push('memos')
    return archive
  }
}))
vi.mock('./owner-session-authority', () => ({ renewOwnerKeySalt: async () => void steps.done.push('identity key') }))
vi.mock('./memory-partition-wiring', () => ({ forgetPartitionLedger: async () => void steps.done.push('ledger') }))

import { PROFILE_KEY_OUT_OF_REACH } from '@shared/encrypted-profile-recovery'
import { askForProfileRecovery, setLockedProfileAside } from './profile-recovery'

beforeEach(() => {
  steps.done = []
  steps.outOfReach = null
  showMessageBox.mockReset()
})

describe('"Create new local profile"', () => {
  it.each(['silent', 'back'] as const)('does not ask while the key may still be there (%s)', async (reason) => {
    steps.outOfReach = reason
    expect(await askForProfileRecovery(null)).toEqual({ ok: false, error: PROFILE_KEY_OUT_OF_REACH[reason] })
    expect(showMessageBox).not.toHaveBeenCalled()
  })

  it('says what starts empty and what stays, and Cancel is the safe answer', async () => {
    showMessageBox.mockResolvedValueOnce({ response: 1 })
    expect(await askForProfileRecovery(null)).toEqual({ ok: false, canceled: true })
    const [question] = showMessageBox.mock.calls[0]
    expect(question).toMatchObject({ defaultId: 1, cancelId: 1 })
    expect(question.buttons[1]).toBe('Cancel')
    for (const part of [
      'settings',
      'API keys',
      'chats',
      'assistants',
      'memory',
      'saved meetings',
      'Nothing is deleted'
    ])
      expect(question.detail).toContain(part)
    showMessageBox.mockResolvedValueOnce({ response: 0 })
    expect(await askForProfileRecovery(null)).toBeNull()
  })

  it('puts the profile away before the new one gets its identity', async () => {
    expect(await setLockedProfileAside()).toMatchObject({ files: ['settings.json'] })
    expect(steps.done).toEqual(['archive', 'memos', 'identity key', 'ledger'])
  })
})
