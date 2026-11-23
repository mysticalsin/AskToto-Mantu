import { describe, expect, it } from 'vitest'
import { buildCrashPayload, decideCrashRestart, deliverCrashReport } from './crash-fallback'

describe('crash fallback', () => {
  it('restarts once, then stays on the fallback', () => {
    expect(decideCrashRestart({ crashesInWindow: 1 })).toBe('restart')
    expect(decideCrashRestart({ crashesInWindow: 2 })).toBe('fallback')
  })

  it('omits secrets and does not claim delivery when intake rejects', () => {
    const payload = buildCrashPayload({
      version: '1',
      os: 'darwin',
      errorName: 'Error',
      stack: 'Error: x',
      transcript: 'secret meeting',
      token: 'abc',
      authorization: 'Bearer abc',
      intakeOk: false,
    })
    expect(payload.delivered).toBe(false)
    expect(JSON.stringify(payload)).not.toMatch(/transcript|recording|credential|token|authorization|Bearer/i)
  })

  it('stays undelivered when the intake URL is missing or the response is not ok', async () => {
    const missing = await deliverCrashReport({
      version: '1',
      os: 'darwin',
      errorName: 'Error',
      stack: 'Error: x'
    })
    expect(missing).toBe(false)

    const rejected = await deliverCrashReport({
      version: '1',
      os: 'darwin',
      errorName: 'Error',
      stack: 'Error: x',
      operatorUrl: 'https://operator.example/',
      fetchImpl: async () => new Response(JSON.stringify({ ok: false }), { status: 200 })
    })
    expect(rejected).toBe(false)
  })

  it('delivers only when the intake returns ok: true', async () => {
    let posted = ''
    const delivered = await deliverCrashReport({
      version: '1',
      os: 'darwin',
      errorName: 'Error',
      stack: 'Error: x',
      operatorUrl: 'https://operator.example/',
      fetchImpl: async (_url, init) => {
        posted = String(init?.body ?? '')
        return new Response(JSON.stringify({ ok: true }), { status: 200 })
      }
    })
    expect(delivered).toBe(true)
    expect(posted).not.toMatch(/transcript|recording|credential|token|authorization|Bearer/i)
  })
})
