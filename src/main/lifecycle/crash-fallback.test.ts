import { describe, expect, it } from 'vitest'
import {
  buildCrashPayload,
  countCrashesInWindow,
  crashDialogButtons,
  decideCrashRestart,
  deliverCrashReport
} from './crash-fallback'

describe('crash fallback', () => {
  it('restarts once, then stays on the fallback', () => {
    expect(decideCrashRestart({ crashesInWindow: 1 })).toBe('restart')
    expect(decideCrashRestart({ crashesInWindow: 2 })).toBe('fallback')
  })

  it('counts crash logs inside 60s and ignores older or unrelated files', () => {
    const now = 120_000
    expect(countCrashesInWindow([{ name: 'crash-1.log', mtimeMs: now - 1_000 }], now)).toBe(1)
    expect(
      countCrashesInWindow(
        [
          { name: 'crash-1.log', mtimeMs: now - 1_000 },
          { name: 'crash-2.log', mtimeMs: now - 2_000 }
        ],
        now
      )
    ).toBe(2)
    expect(countCrashesInWindow([{ name: 'crash-old.log', mtimeMs: now - 60_001 }], now)).toBe(0)
    expect(countCrashesInWindow([{ name: 'notes.txt', mtimeMs: now - 1_000 }], now)).toBe(0)
  })

  it('offers relaunch once, then only Continue', () => {
    expect(crashDialogButtons('restart').buttons).toEqual(['Relaunch Métis', 'Continue'])
    expect(crashDialogButtons('fallback').buttons).toEqual(['Continue'])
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
