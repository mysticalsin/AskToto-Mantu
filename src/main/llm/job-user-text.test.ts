import { describe, expect, it } from 'vitest'
import type { AskStart } from '@shared/ipc'
import { userText } from './shared'

/** A background job (coach check, translation, memory extraction) sends its own order and no document order. */
describe('the user turn of a background job', () => {
  const job = { id: 'j', prompt: '', transcript: 'Bonjour a tous', history: [] }

  it.each(['recap', 'summary'] as const)('is the payload alone in %s mode', (mode) => {
    expect(userText({ ...job, mode, job: true } as unknown as AskStart)).toBe('Bonjour a tous')
  })

  it('leaves a real recap worded as before', () => {
    expect(userText({ ...job, mode: 'recap' } as unknown as AskStart)).toContain(
      'Produce the detailed post-meeting document'
    )
  })
})
