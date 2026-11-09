import { describe, expect, it, vi } from 'vitest'
import { IPC } from '../shared/ipc'
import { createDealDecisionPreloadApi } from './deal-decision'

describe('deal decision preload bridge', () => {
  it('sends the deal name and decision on brain:setDealDecision, and null to clear', async () => {
    const invoke = vi.fn().mockResolvedValue({ ok: true })
    const api = createDealDecisionPreloadApi({ invoke } as never)
    const decision = {
      result: 'killed' as const,
      decided_on: '2026-03-01',
      reason_category: 'timing' as const,
      reason: 'Budget frozen',
      evidence: []
    }
    await expect(api.brainSetDealDecision('Acme Expansion', decision)).resolves.toEqual({ ok: true })
    await api.brainSetDealDecision('Acme Expansion', null)
    expect(invoke.mock.calls).toEqual([
      [IPC.brainSetDealDecision, { dealSlug: 'Acme Expansion', decision }],
      [IPC.brainSetDealDecision, { dealSlug: 'Acme Expansion', decision: null }]
    ])
  })
})
