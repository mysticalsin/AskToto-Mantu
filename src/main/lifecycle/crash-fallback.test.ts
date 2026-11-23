import { describe, expect, it } from 'vitest'
import { buildCrashPayload, decideCrashRestart } from './crash-fallback'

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
})
