import { describe, expect, it, vi } from 'vitest'
import { dustConversationState } from './dust-conversation-state'

vi.mock('electron', () => ({ app: { getPath: () => '/tmp' } }))
vi.mock('../auth', () => ({ authStatus: () => ({ email: null, name: null }) }))
vi.mock('../logger', () => ({ mainLog: { info: vi.fn(), warn: vi.fn() }, auditLog: vi.fn() }))

/** A thread saved by an earlier run must not read as live because this run counts from the same number. */
describe('the Dust conversation stamp', () => {
  it('does not restart at zero on a new launch', async () => {
    await import('./dust')
    expect(dustConversationState().epoch).toBeGreaterThan(1_000_000)
  })
})
