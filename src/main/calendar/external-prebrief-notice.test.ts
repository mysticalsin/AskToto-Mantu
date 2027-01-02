import { describe, expect, it, vi } from 'vitest'

vi.mock('electron')
vi.mock('../auth', () => ({ getGraphToken: async () => null, getGraphTokenOutcome: async () => null }))
vi.mock('../logger', () => ({ auditLog: vi.fn(), mainLog: { warn: vi.fn(), info: vi.fn() } }))

import type { ExternalPreBriefPayload } from '@shared/external-prebrief'
import { externalPreBriefNotice } from './external-prebrief'

describe('externalPreBriefNotice', () => {
  it('is dropped once the meeting has started, when quiet mode held it back', () => {
    const payload = { company: 'Northwind', minutesUntil: 5, attendees: [], deals: [] }
    const notice = externalPreBriefNotice(payload as unknown as ExternalPreBriefPayload)
    expect(notice).toEqual({ title: 'Northwind in 5 min', body: 'Northwind', heldForMs: 5 * 60_000 })
  })
})
