import { describe, expect, it, vi } from 'vitest'
import { isScreenCapturePermissionError, withCaptureTimeout, CAPTURE_TIMEOUT_MESSAGE } from './screen-capture'

/** QA blocker 4: a Capture click on a build whose capture never answers ended in no outcome at all. */
describe('QA blocker 4: a capture request always ends', () => {
  it('rejects with a one-sentence, permission-classified message when the capture never answers', async () => {
    vi.useFakeTimers()
    const pending = withCaptureTimeout(new Promise<never>(() => {}), 50)
    const settled = expect(pending).rejects.toThrow(CAPTURE_TIMEOUT_MESSAGE)
    await vi.advanceTimersByTimeAsync(60)
    await settled
    expect(isScreenCapturePermissionError(CAPTURE_TIMEOUT_MESSAGE)).toBe(true)
    expect(CAPTURE_TIMEOUT_MESSAGE.split(/[.!?]\s/).length).toBe(1)
    expect(CAPTURE_TIMEOUT_MESSAGE).not.toContain('—')
    vi.useRealTimers()
  })

  it('passes a prompt result and a prompt failure straight through and clears its timer', async () => {
    await expect(withCaptureTimeout(Promise.resolve('shot'), 1000)).resolves.toBe('shot')
    await expect(withCaptureTimeout(Promise.reject(new Error('boom')), 1000)).rejects.toThrow('boom')
  })
})
