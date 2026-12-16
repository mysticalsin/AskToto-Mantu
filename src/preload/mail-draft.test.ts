import { describe, expect, it, vi } from 'vitest'
import { IPC } from '../shared/ipc'
import { createMailDraftPreloadApi } from './mail-draft'

describe('mail draft preload bridge (005)', () => {
  it('005-FR-009: forwards the subject and body to mail:openDraft and returns its answer unchanged', async () => {
    const answer = { opened: true, truncated: true, copied: true }
    const invoke = vi.fn().mockResolvedValue(answer)
    const email = { subject: 'Recap: Weekly sync', body: 'Action items\r\n- Send the deck' }
    await expect(createMailDraftPreloadApi({ invoke }).openMailDraft(email)).resolves.toEqual(answer)
    expect(invoke).toHaveBeenCalledTimes(1)
    expect(invoke).toHaveBeenCalledWith(IPC.openMailDraft, email)
  })
})
