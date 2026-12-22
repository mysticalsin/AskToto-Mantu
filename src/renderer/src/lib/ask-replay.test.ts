import { describe, expect, it } from 'vitest'
import { replayAsk } from './ask-replay'

describe('replayAsk', () => {
  const last = { mode: 'recap', transcript: 'old words' }
  const echo = (request: { transcript?: string }): string => request.transcript ?? ''

  it('writes a new summary from the improved transcript, and replays as it was without one', () => {
    expect(replayAsk(echo, last, 'better words')).toBe('better words')
    expect(replayAsk(echo, last)).toBe('old words')
    expect(replayAsk(echo, null, 'better words')).toBe('')
  })
})
