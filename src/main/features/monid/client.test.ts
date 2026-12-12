import { describe, expect, it, vi } from 'vitest'
import { createMonidClient } from './client'

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  })
}

describe('createMonidClient', () => {
  it('blocks requests when managed egress policy denies api.monid.ai', async () => {
    const fetchFn = vi.fn()
    const client = createMonidClient({
      apiKey: () => 'placeholder-not-a-real-key',
      fetchFn,
      egressAllowed: () => false
    })
    const wallet = await client.checkWallet()
    expect(wallet.ok).toBe(false)
    expect(wallet.error).toContain('egress')
    expect(fetchFn).not.toHaveBeenCalled()
  })

  it('reads workspace name and balance from /v1/auth/whoami and /v1/wallet/balance', async () => {
    const fetchFn = vi.fn(async (url: string) => {
      if (url.endsWith('/v1/auth/whoami')) {
        return jsonResponse({ workspace: { name: 'Mantu Workspace' } })
      }
      if (url.endsWith('/v1/wallet/balance')) {
        return jsonResponse({ balance: { value: 1.25 }, held: { value: 0.01 } })
      }
      return jsonResponse({}, 404)
    })
    const client = createMonidClient({ apiKey: () => 'placeholder-not-a-real-key', fetchFn })
    const wallet = await client.checkWallet()
    expect(wallet).toEqual({
      ok: true,
      workspaceName: 'Mantu Workspace',
      balanceUsd: 1.25,
      heldUsd: 0.01
    })
  })

  it('polls async 202 runs until COMPLETED and converts micro-dollar billing', async () => {
    let polls = 0
    const fetchFn = vi.fn(async (url: string) => {
      if (url.endsWith('/v1/run')) {
        return jsonResponse({ runId: 'run_123', status: 'QUEUED' }, 202)
      }
      if (url.endsWith('/v1/runs/run_123')) {
        polls += 1
        if (polls === 1) return jsonResponse({ runId: 'run_123', status: 'RUNNING' })
        return jsonResponse({
          runId: 'run_123',
          status: 'COMPLETED',
          output: { name: 'Acme' },
          billing: { reportedCost: { value: 4900, unit: 'MICRO_DOLLAR' } }
        })
      }
      return jsonResponse({}, 404)
    })
    const client = createMonidClient({
      apiKey: () => 'placeholder-not-a-real-key',
      fetchFn,
      sleep: async () => undefined
    })
    const res = await client.run<{ name: string }>('hunterio', '/combined/find', {
      queryParams: { email: 'alice@acme.com' }
    })
    expect(res.ok).toBe(true)
    expect(res.output).toEqual({ name: 'Acme' })
    expect(res.costUsd).toBeCloseTo(0.0049, 6)
    expect(polls).toBe(2)
  })

  it('surfaces 402 payment errors clearly', async () => {
    const fetchFn = vi.fn(async () => jsonResponse({ message: 'insufficient funds' }, 402))
    const client = createMonidClient({ apiKey: () => 'placeholder-not-a-real-key', fetchFn })
    const res = await client.run('ploid', '/linkedin/profile', { queryParams: { url: 'https://linkedin.com/in/a' } })
    expect(res.ok).toBe(false)
    expect(res.status).toBe(402)
    expect(res.error).toContain('balance')
  })
})
