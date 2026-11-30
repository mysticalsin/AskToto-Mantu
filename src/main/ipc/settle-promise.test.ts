import { describe, expect, it } from 'vitest'
import { settleFireAndForget } from './settle-promise'

describe('settleFireAndForget', () => {
  it('does not surface a rejected open as an unhandledRejection', async () => {
    const reasons: unknown[] = []
    const onRejection = (reason: unknown): void => {
      reasons.push(reason)
    }
    process.on('unhandledRejection', onRejection)
    try {
      settleFireAndForget(Promise.reject(new Error('no handler for this url')))
      await new Promise((resolve) => setImmediate(resolve))
      expect(reasons).toEqual([])
    } finally {
      process.off('unhandledRejection', onRejection)
    }
  })
})
