// The Operator decision calls carry the spoken command or an evidence snapshot to a company AI service, so
// they stop when the stored profile holds an on-device choice.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ held: null as string | null }))
vi.mock('./on-device-intent', () => ({ onDeviceSendRefusal: () => state.held }))

import { decideActionDisambiguate, decideIntelClassify } from './metis-decide-client'

const BASE = 'https://operator.example.test'

const okFetch = () =>
  vi.fn(async () => ({
    ok: true,
    json: async () => ({ ok: true, result: { adapterId: 'desktop.open_notes', label: 'on track' }, confidence: 0.9 })
  })) as unknown as typeof fetch

describe('Operator decision calls with an on-device choice', () => {
  beforeEach(() => {
    state.held = null
  })

  it('does not send a spoken command', async () => {
    state.held = 'held'
    const fetchImpl = okFetch()

    const result = await decideActionDisambiguate({
      operatorBaseUrl: BASE,
      authorizationHeader: 'Bearer test',
      transcript: 'open the notes for Maria',
      candidates: ['desktop.open_notes'],
      fetchImpl
    })

    expect(fetchImpl).not.toHaveBeenCalled()
    expect(result.ok).toBe(false)
  })

  it('does not send an evidence snapshot', async () => {
    state.held = 'held'
    const fetchImpl = okFetch()

    const result = await decideIntelClassify({
      operatorBaseUrl: BASE,
      authorizationHeader: 'Bearer test',
      evidence: { notes: 3 },
      fetchImpl
    })

    expect(fetchImpl).not.toHaveBeenCalled()
    expect(result).toMatchObject({ ok: false, assistUnavailable: true })
  })

  it('sends for an ordinary profile', async () => {
    const fetchImpl = okFetch()

    await decideActionDisambiguate({
      operatorBaseUrl: BASE,
      authorizationHeader: 'Bearer test',
      transcript: 'open the notes',
      candidates: ['desktop.open_notes'],
      fetchImpl
    })
    await decideIntelClassify({ operatorBaseUrl: BASE, authorizationHeader: 'Bearer test', evidence: {}, fetchImpl })

    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })
})
