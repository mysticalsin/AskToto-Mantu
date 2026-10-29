import { describe, expect, it } from 'vitest'
import { friendlyLoadError, TIMEOUT_COPY } from './load-error'
import { withTimeout } from './with-timeout'

describe('friendlyLoadError (MI-4)', () => {
  it('maps a timeout to plain copy without the technical label', async () => {
    const err = await withTimeout(new Promise<string>(() => {}), 1, 'intelligence.getData').catch((e: Error) => e)
    const out = friendlyLoadError(err as Error)
    expect(out.message).toBe(TIMEOUT_COPY)
    expect(out.message).not.toContain('intelligence.getData')
    expect(out.message).not.toMatch(/timed out after/)
    expect(TIMEOUT_COPY).toMatch(/meetings folder/)
  })

  it('leaves other errors untouched', () => {
    const e = new Error('Live brain bridge unavailable')
    expect(friendlyLoadError(e)).toBe(e)
  })

  it('shows the plain reason from a rejected IPC call, not the Electron wrapper [STRESS-D1]', () => {
    const wrapped = new Error(
      "Error invoking remote method 'brain:read': Error: Mantu Intelligence couldn't read your brain just now. Nothing was changed. Try again in a moment."
    )
    expect(friendlyLoadError(wrapped).message).toBe(
      "Mantu Intelligence couldn't read your brain just now. Nothing was changed. Try again in a moment."
    )
  })
})
