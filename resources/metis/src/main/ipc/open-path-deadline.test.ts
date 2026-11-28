import { afterEach, describe, expect, it, vi } from 'vitest'
import { OPEN_PATH_UNANSWERED, OPEN_PATH_WAIT_MS, openPathWithDeadline } from './open-path-deadline'

afterEach(() => {
  vi.useRealTimers()
})

describe('openPathWithDeadline', () => {
  it('returns the system error when the opener answers', async () => {
    await expect(openPathWithDeadline(async () => 'missing', '/meetings')).resolves.toBe('missing')
    await expect(openPathWithDeadline(async () => '', '/meetings')).resolves.toBe('')
  })

  it('says it could not be opened when the system never answers', async () => {
    vi.useFakeTimers()
    const pending = openPathWithDeadline(() => new Promise<string>(() => undefined), '/meetings')
    await vi.advanceTimersByTimeAsync(OPEN_PATH_WAIT_MS)
    await expect(pending).resolves.toBe(OPEN_PATH_UNANSWERED)
  })
})
