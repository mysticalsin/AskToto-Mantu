import { describe, expect, it, vi } from 'vitest'
import { resolveReviewGuardChoice } from './navigation-guard'

describe('review guard grant clock', () => {
  it('measures startGrantLikelyExpired with performance.now', async () => {
    const spy = vi.spyOn(performance, 'now').mockReturnValue(1_000)
    try {
      const result = await resolveReviewGuardChoice('save', async () => true, true)
      expect(spy).toHaveBeenCalled()
      expect(result.proceed).toBe(true)
    } finally {
      spy.mockRestore()
    }
  })
})
